/**
 * Unit tests for NavigationService's pluggable BaseEntityRecordOpener registry,
 * ForceEntityForm opt-out, priority ordering, sync/async fallbacks, lazy opener loading,
 * and SwitchToAppByNameOrID helper.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Subject } from 'rxjs';
import { WorkspaceStateManager, CreateDefaultWorkspaceConfiguration } from '@memberjunction/ng-base-application';
import type { NavItem } from '@memberjunction/ng-base-application';
import { CompositeKey } from '@memberjunction/core';
import { ClassFactory, MJGlobal, RegisterClassEx } from '@memberjunction/global';
import { NavigationService } from '../navigation.service';
import { BaseEntityRecordOpener } from '../entity-record-opener';
import { SetRecordOpenStyle } from '../record-open-style';

vi.mock('@angular/core', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    Directive: () => <T>(target: T) => target,
    Injectable: () => <T>(target: T) => target,
    inject: vi.fn(),
  };
});
vi.mock('@angular/router', () => ({}));
vi.mock('golden-layout', () => ({ VirtualLayout: class {} }));
vi.mock('@memberjunction/ng-base-types', () => ({ BaseAngularComponent: class {} }));
vi.mock('@memberjunction/core', () => ({
  BaseEntity: class {},
  Metadata: {
    Provider: {
      EntityByName: (name: string) => ({ DisplayName: name, Name: name }),
      GetCachedRecordNameOnlyIfCached: () => undefined,
      Applications: [],
    },
  },
  CompositeKey: class {
    KeyValuePairs: Array<{ FieldName: string; Value: string }>;
    constructor(pairs?: Array<{ FieldName: string; Value: string }>) {
      this.KeyValuePairs = pairs ?? [{ FieldName: 'ID', Value: 'rec-1' }];
    }
    ToURLSegment(): string {
      return this.KeyValuePairs.map(p => `${p.FieldName}|${p.Value}`).join('||');
    }
    static FromID(id: string) {
      return new this([{ FieldName: 'ID', Value: id }]);
    }
    static FromURLSegment(_entity: unknown, seg: string) {
      const val = seg.includes('|') ? seg.split('|')[1] : seg;
      return new this([{ FieldName: 'ID', Value: val }]);
    }
  },
  StartupManager: { Instance: {} },
  LogError: vi.fn(),
  LogStatus: vi.fn(),
}));
vi.mock('@memberjunction/core-entities', () => ({
  ResourceData: class {},
  UserInfoEngine: { Instance: {} },
  DashboardEngine: { Instance: {} },
}));

interface TestApp {
  ID: string;
  Name: string;
  Path: string;
  GetColor(): string;
  GetNavItems(): Promise<NavItem[]>;
  CreateDefaultTab(): Promise<{ ApplicationId: string; Title: string; Configuration: Record<string, unknown>; IsPinned: boolean }>;
}

const INBOX_APP_ID = '78B0C46C-2E66-4956-9FBF-71B204FEFB68';
const DATA_EXPLORER_APP_ID = 'D0000000-0000-4000-8000-00000000000D';
const HOME_APP_ID = 'A0000000-0000-4000-8000-00000000000A';

function makeApp(id: string, name: string, path: string, navLabel: string): TestApp {
  const navItem: NavItem = { Label: navLabel, ResourceType: 'Custom', DriverClass: `${name}Resource`, isDefault: true };
  return {
    ID: id,
    Name: name,
    Path: path,
    GetColor: () => 'var(--mj-brand-primary)',
    GetNavItems: async () => [navItem],
    CreateDefaultTab: async () => ({
      ApplicationId: id,
      Title: navLabel,
      Configuration: { resourceType: 'Custom', driverClass: `${name}Resource`, navItemName: navLabel },
      IsPinned: false,
    }),
  };
}

function createHarness() {
  const manager = new WorkspaceStateManager();
  manager.UpdateConfiguration(CreateDefaultWorkspaceConfiguration());
  const openTabSpy = vi.spyOn(manager, 'OpenTab');
  const openTabForcedSpy = vi.spyOn(manager, 'OpenTabForced');

  const homeApp = makeApp(HOME_APP_ID, 'Home', 'home', 'Home');
  const inboxApp = makeApp(INBOX_APP_ID, 'Inbox', 'inbox', 'Inbox');
  const dataExplorerApp = makeApp(DATA_EXPLORER_APP_ID, 'Data Explorer', 'data-explorer', 'Data');
  const apps: TestApp[] = [homeApp, inboxApp, dataExplorerApp];
  let activeApp: TestApp = homeApp;

  const appManager = {
    GetActiveApp: () => activeApp,
    GetAllApps: () => apps,
    GetAppById: (id: string) => apps.find(a => a.ID.toLowerCase() === id.toLowerCase()),
    GetAppByName: (name: string) => apps.find(a => a.Name.toLowerCase() === name.toLowerCase()),
    GetAppByPath: (path: string) => apps.find(a => a.Path.toLowerCase() === path.toLowerCase()),
    SetActiveApp: vi.fn(async (id: string) => {
      const found = apps.find(a => a.ID.toLowerCase() === id.toLowerCase());
      if (found) activeApp = found;
    }),
  };

  const service = Object.create(NavigationService.prototype) as NavigationService;
  Object.assign(service as unknown as Record<string, unknown>, {
    workspaceManager: manager,
    appManager,
    shiftKeyPressed: false,
    ShiftClickOpensNewTab: true,
    subscriptions: [],
    queryParamChanged$: new Subject(),
    resourceLoaded$: new Subject(),
    dashboardEditModeRequests: new Subject(),
    dashboardRecordKeyRequests: new Subject(),
    beforeNavigate$: new Subject(),
    _homeAppId: undefined,
    _homeAppColor: null,
  });

  const switchToAppSpy = vi.spyOn(service, 'SwitchToApp');
  return { service, manager, openTabSpy, openTabForcedSpy, switchToAppSpy, appManager };
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise(resolve => setTimeout(resolve, 0));
}

describe('NavigationService — BaseEntityRecordOpener registry & SwitchToAppByNameOrID', () => {
  let savedRegistrations: unknown[];

  beforeEach(() => {
    const factory = MJGlobal.Instance.ClassFactory as unknown as { _registrations: unknown[] };
    savedRegistrations = [...factory._registrations];
  });

  afterEach(() => {
    const factory = MJGlobal.Instance.ClassFactory as unknown as { _registrations: unknown[] };
    factory._registrations.length = 0;
    factory._registrations.push(...savedRegistrations);
    delete (globalThis as { __mj_lazy_registry__?: unknown }).__mj_lazy_registry__;
    vi.restoreAllMocks();
  });

  it('delegates OpenEntityRecord to a matching registered opener and opens ZERO Entity Form tabs', async () => {
    const handledCalls: string[] = [];

    @RegisterClassEx(BaseEntityRecordOpener, { key: 'MJ: Inbox Threads', priority: 100 })
    class TestInboxThreadOpener extends BaseEntityRecordOpener {
      public override async Open(nav: NavigationService, _entity: string, key: CompositeKey): Promise<boolean> {
        const id = String(key.KeyValuePairs[0]?.Value ?? '');
        handledCalls.push(id);
        return nav.SwitchToApp(INBOX_APP_ID, 'Inbox', { thread: id });
      }
    }
    expect(TestInboxThreadOpener).toBeDefined();

    const { service, openTabSpy, openTabForcedSpy, switchToAppSpy } = createHarness();
    const key = CompositeKey.FromID('thread-abc-123');

    const tabId = service.OpenEntityRecord('MJ: Inbox Threads', key);
    await flushMicrotasks();

    expect(tabId).toBe('');
    expect(handledCalls).toEqual(['thread-abc-123']);
    expect(switchToAppSpy).toHaveBeenCalledWith(INBOX_APP_ID, 'Inbox', { thread: 'thread-abc-123' });
    // Verify no generic Entity Form tab (resourceType === 'Records') was opened
    const openedRecordTabs = [...openTabSpy.mock.calls, ...openTabForcedSpy.mock.calls]
      .filter(call => (call[0] as { Configuration?: { resourceType?: string } })?.Configuration?.resourceType === 'Records');
    expect(openedRecordTabs).toHaveLength(0);
  });

  it('bypasses registered openers and opens standard Entity Form when ForceEntityForm: true', async () => {
    const openerSpy = vi.fn(() => true);

    @RegisterClassEx(BaseEntityRecordOpener, { key: 'MJ: Inbox Threads', priority: 100 })
    class BypassedOpener extends BaseEntityRecordOpener {
      public override Open(): boolean {
        return openerSpy();
      }
    }
    expect(BypassedOpener).toBeDefined();

    const { service, openTabSpy, openTabForcedSpy } = createHarness();
    const tabId = service.OpenEntityRecord('MJ: Inbox Threads', CompositeKey.FromID('thread-1'), {
      ForceEntityForm: true,
    });
    await flushMicrotasks();

    expect(openerSpy).not.toHaveBeenCalled();
    expect(tabId).not.toBe('');
    const allCalls = [...openTabSpy.mock.calls, ...openTabForcedSpy.mock.calls];
    expect(allCalls.some(call => (call[0] as { Configuration?: { Entity?: string } })?.Configuration?.Entity === 'MJ: Inbox Threads')).toBe(true);
  });

  it('executes multiple registered openers in descending priority order and stops at the first handler returning true', async () => {
    const callOrder: string[] = [];

    @RegisterClassEx(BaseEntityRecordOpener, { key: 'MJ: Custom Items', priority: 50 })
    class LowPriorityOpener extends BaseEntityRecordOpener {
      public override Open(): boolean {
        callOrder.push('low-50');
        return true;
      }
    }

    @RegisterClassEx(BaseEntityRecordOpener, { key: 'MJ: Custom Items', priority: 200 })
    class HighPriorityOpener extends BaseEntityRecordOpener {
      public override Open(): boolean {
        callOrder.push('high-200');
        return false; // declines -> should fall through to priority 150
      }
    }

    @RegisterClassEx(BaseEntityRecordOpener, { key: 'MJ: Custom Items', priority: 150 })
    class MidPriorityOpener extends BaseEntityRecordOpener {
      public override async Open(): Promise<boolean> {
        callOrder.push('mid-150');
        return true; // handles -> low-50 must NOT run
      }
    }

    expect([LowPriorityOpener, HighPriorityOpener, MidPriorityOpener]).toHaveLength(3);

    const { service, openTabSpy, openTabForcedSpy } = createHarness();
    service.OpenEntityRecord('MJ: Custom Items', CompositeKey.FromID('item-9'));
    await flushMicrotasks();

    expect(callOrder).toEqual(['high-200', 'mid-150']);
    expect(openTabSpy).not.toHaveBeenCalled();
    expect(openTabForcedSpy).not.toHaveBeenCalled();
  });

  it('falls back to standard Entity Form when an async opener returns false or throws', async () => {
    const callOrder: string[] = [];

    @RegisterClassEx(BaseEntityRecordOpener, { key: 'MJ: Fragile Items', priority: 200 })
    class ThrowingOpener extends BaseEntityRecordOpener {
      public override async Open(): Promise<boolean> {
        callOrder.push('throw-200');
        throw new Error('simulated transient failure');
      }
    }

    @RegisterClassEx(BaseEntityRecordOpener, { key: 'MJ: Fragile Items', priority: 100 })
    class DecliningOpener extends BaseEntityRecordOpener {
      public override async Open(): Promise<boolean> {
        callOrder.push('decline-100');
        return false;
      }
    }

    expect([ThrowingOpener, DecliningOpener]).toHaveLength(2);

    const { service, openTabSpy, openTabForcedSpy } = createHarness();
    service.OpenEntityRecord('MJ: Fragile Items', CompositeKey.FromID('fragile-1'));
    await flushMicrotasks();

    expect(callOrder).toEqual(['throw-200', 'decline-100']);
    const allCalls = [...openTabSpy.mock.calls, ...openTabForcedSpy.mock.calls];
    expect(allCalls.some(call => (call[0] as { Configuration?: { Entity?: string } })?.Configuration?.Entity === 'MJ: Fragile Items')).toBe(true);
  });

  it('respects CanOpen() returning false and skips straight to fallback Entity Form synchronously', () => {
    const openSpy = vi.fn(() => true);

    @RegisterClassEx(BaseEntityRecordOpener, { key: 'MJ: Guarded Items', priority: 100 })
    class GuardedOpener extends BaseEntityRecordOpener {
      public override CanOpen(): boolean {
        return false;
      }
      public override Open(): boolean {
        return openSpy();
      }
    }
    expect(GuardedOpener).toBeDefined();

    const { service } = createHarness();
    const tabId = service.OpenEntityRecord('MJ: Guarded Items', CompositeKey.FromID('g-1'));

    expect(openSpy).not.toHaveBeenCalled();
    expect(tabId).not.toBe('');
  });

  it('triggers lazy chunk loading when HasLazyEntityRecordOpener returns true and runs the loaded opener', async () => {
    const lazyOpened: string[] = [];
    (globalThis as { __mj_lazy_registry__?: { Has: (k: string) => boolean } }).__mj_lazy_registry__ = {
      Has: (compoundKey: string) => compoundKey === 'BaseEntityRecordOpener::MJ: Deferred Items',
    };

    const getRegAsyncSpy = vi.spyOn(ClassFactory.prototype, 'GetRegistrationAsync').mockImplementation(async () => {
      @RegisterClassEx(BaseEntityRecordOpener, { key: 'MJ: Deferred Items', priority: 100 })
      class LazyLoadedOpener extends BaseEntityRecordOpener {
        public override async Open(_nav: NavigationService, _entity: string, key: CompositeKey): Promise<boolean> {
          lazyOpened.push(String(key.KeyValuePairs[0]?.Value ?? ''));
          return true;
        }
      }
      expect(LazyLoadedOpener).toBeDefined();
      return MJGlobal.Instance.ClassFactory.GetRegistration(BaseEntityRecordOpener, 'MJ: Deferred Items');
    });

    const { service, openTabSpy, openTabForcedSpy } = createHarness();
    const tabId = service.OpenEntityRecord('MJ: Deferred Items', CompositeKey.FromID('def-42'));
    await flushMicrotasks();

    expect(tabId).toBe('');
    expect(getRegAsyncSpy).toHaveBeenCalledWith(BaseEntityRecordOpener, 'MJ: Deferred Items');
    expect(lazyOpened).toEqual(['def-42']);
    expect(openTabSpy).not.toHaveBeenCalled();
    expect(openTabForcedSpy).not.toHaveBeenCalled();
  });

  it('SwitchToAppByNameOrID resolves by UUID (case-insensitive), exact Name, case-insensitive Name, and Path slug', async () => {
    const { service, switchToAppSpy } = createHarness();

    // 1. UUID (lowercase)
    expect(await service.SwitchToAppByNameOrID(INBOX_APP_ID.toLowerCase(), 'Inbox', { view: 'calendar' })).toBe(true);
    expect(switchToAppSpy).toHaveBeenLastCalledWith(INBOX_APP_ID, 'Inbox', { view: 'calendar' });

    // 2. Exact & case-insensitive Name
    expect(await service.SwitchToAppByNameOrID('inbox', 'Inbox', { view: 'starred' })).toBe(true);
    expect(switchToAppSpy).toHaveBeenLastCalledWith(INBOX_APP_ID, 'Inbox', { view: 'starred' });

    // 3. URL Path slug
    expect(await service.SwitchToAppByNameOrID('data-explorer', 'Data')).toBe(true);
    expect(switchToAppSpy).toHaveBeenLastCalledWith(DATA_EXPLORER_APP_ID, 'Data', undefined);

    // 4. Unknown app returns false without throwing
    expect(await service.SwitchToAppByNameOrID('Nonexistent App')).toBe(false);
    expect(await service.SwitchToAppByNameOrID('   ')).toBe(false);
  });

  it('prevents an older declining async opener from overriding a newer record selection (H2)', async () => {
    let resolveSlow!: (handled: boolean) => void;
    @RegisterClassEx(BaseEntityRecordOpener, { key: 'MJ: Inbox Threads', priority: 100 })
    class SlowOpener extends BaseEntityRecordOpener {
      public override Open(): Promise<boolean> {
        return new Promise<boolean>(resolve => {
          resolveSlow = resolve;
        });
      }
    }
    expect(SlowOpener).toBeDefined();

    const { service, manager } = createHarness();
    service.OpenEntityRecord('MJ: Inbox Threads', CompositeKey.FromID('T1'));
    const latestTabId = service.OpenEntityRecord('MJ: Inbox Threads', CompositeKey.FromID('T2'), {
      ForceEntityForm: true,
    });

    resolveSlow(false);
    await flushMicrotasks();

    expect(manager.GetActiveTabId()).toBe(latestTabId);
    const openRecordTabs = manager.GetConfiguration()?.tabs.filter(t => t.configuration?.['resourceType'] === 'Records') ?? [];
    expect(openRecordTabs).toHaveLength(1);
    expect(openRecordTabs[0].resourceRecordId).toBe('ID|T2');
  });

  it('aborts CancelSignal when a newer navigation supersedes a pending async opener (H2)', async () => {
    let capturedSignal: AbortSignal | undefined;
    @RegisterClassEx(BaseEntityRecordOpener, { key: 'MJ: Inbox Messages', priority: 100 })
    class SignalAwareOpener extends BaseEntityRecordOpener {
      public override async Open(_nav: NavigationService, _entity: string, _key: CompositeKey, opts?: { CancelSignal?: AbortSignal }): Promise<boolean> {
        capturedSignal = opts?.CancelSignal;
        await new Promise(resolve => setTimeout(resolve, 10));
        return false;
      }
    }
    expect(SignalAwareOpener).toBeDefined();

    const { service } = createHarness();
    service.OpenEntityRecord('MJ: Inbox Messages', CompositeKey.FromID('M1'));
    expect(capturedSignal?.aborted).toBe(false);

    service.OpenEntityRecord('MJ: Inbox Messages', CompositeKey.FromID('M2'), { ForceEntityForm: true });
    expect(capturedSignal?.aborted).toBe(true);
  });

  it('honors BeforeNavigate$ cancellation of the opener destination without falling back to Entity Form (H3)', async () => {
    @RegisterClassEx(BaseEntityRecordOpener, { key: 'MJ: Inbox Threads', priority: 100 })
    class RedirectOpener extends BaseEntityRecordOpener {
      public override Open(nav: NavigationService): Promise<boolean> {
        return nav.SwitchToApp(INBOX_APP_ID, 'Inbox');
      }
    }
    expect(RedirectOpener).toBeDefined();

    const { service, manager } = createHarness();
    service.BeforeNavigate$.subscribe(event => {
      if (event.Target.Kind === 'nav-item') {
        event.Cancel = true;
      }
    });

    service.OpenEntityRecord('MJ: Inbox Threads', CompositeKey.FromID('T1'));
    await flushMicrotasks();

    expect(manager.GetConfiguration()?.tabs ?? []).toHaveLength(0);
  });

  it('loads an unloaded higher-priority lazy opener even when a lower-priority eager opener is already registered (H4)', async () => {
    const called: string[] = [];

    @RegisterClassEx(BaseEntityRecordOpener, { key: 'MJ: Hybrid Entity', priority: 10 })
    class EagerLowOpener extends BaseEntityRecordOpener {
      public override Open(): boolean {
        called.push('eager-10');
        return true;
      }
    }
    expect(EagerLowOpener).toBeDefined();

    let loaded = false;
    (globalThis as {
      __mj_lazy_registry__?: {
        HasUnloaded: (k: string) => boolean;
        LoadExact: (k: string) => Promise<boolean>;
      };
    }).__mj_lazy_registry__ = {
      HasUnloaded: (compoundKey: string) => !loaded && compoundKey.toLowerCase() === 'baseentityrecordopener::mj: hybrid entity',
      LoadExact: async () => {
        loaded = true;
        @RegisterClassEx(BaseEntityRecordOpener, { key: 'MJ: Hybrid Entity', priority: 200 })
        class LazyHighOpener extends BaseEntityRecordOpener {
          public override Open(): boolean {
            called.push('lazy-200');
            return true;
          }
        }
        expect(LazyHighOpener).toBeDefined();
        return true;
      },
    };

    const { service } = createHarness();
    service.OpenEntityRecord('  mj: hybrid entity  ', CompositeKey.FromID('H1'));
    await flushMicrotasks();

    expect(loaded).toBe(true);
    expect(called).toEqual(['lazy-200']);
  });

  it('bypasses registered openers when formMode is "standard" (M2)', () => {
    const openerSpy = vi.fn(() => true);
    @RegisterClassEx(BaseEntityRecordOpener, { key: 'MJ: Inbox Threads', priority: 100 })
    class StandardBypassOpener extends BaseEntityRecordOpener {
      public override Open(): boolean {
        return openerSpy();
      }
    }
    expect(StandardBypassOpener).toBeDefined();

    const { service } = createHarness();
    const tabId = service.OpenEntityRecord('MJ: Inbox Threads', CompositeKey.FromID('T-std'), {
      formMode: 'standard',
    });

    expect(openerSpy).not.toHaveBeenCalled();
    expect(tabId).not.toBe('');
  });

  it('does not write queryParams onto an unrelated active tab when CreateDefaultTab returns null (M4)', async () => {
    const { service, manager, appManager } = createHarness();
    // Open a Home tab first so Home is active
    await service.SwitchToApp(HOME_APP_ID, 'Home');
    const homeTabId = manager.GetActiveTabId()!;
    expect(homeTabId).toBeTruthy();

    // Make Inbox CreateDefaultTab return null (no tabs for Inbox)
    const inboxApp = appManager.GetAppById(INBOX_APP_ID)!;
    inboxApp.CreateDefaultTab = async () => null as unknown as ReturnType<TestApp['CreateDefaultTab']>;

    const switched = await service.SwitchToAppByNameOrID('Inbox', undefined, { view: 'calendar' });
    expect(switched).toBe(false);

    const homeTab = manager.GetTab(homeTabId);
    expect(homeTab?.configuration?.['queryParams']).toBeUndefined();
  });

  it('OpenAppFromChat notifies on unavailable apps and stays silent on BeforeNavigate$ cancellation (L4)', async () => {
    const { service } = createHarness();
    const raiseEventSpy = vi.spyOn(MJGlobal.Instance, 'RaiseEvent').mockImplementation(() => undefined);

    // Unavailable app -> returns false and emits DisplaySimpleNotificationRequest warning
    expect(await service.OpenAppFromChat({ AppNameOrID: 'DoesNotExist' })).toBe(false);
    expect(raiseEventSpy).toHaveBeenCalledTimes(1);
    expect(raiseEventSpy).toHaveBeenCalledWith(expect.objectContaining({
      args: expect.objectContaining({ style: 'warning' }),
    }));

    // Canceled navigation -> returns false and does NOT warn
    raiseEventSpy.mockClear();
    service.BeforeNavigate$.subscribe(e => {
      e.Cancel = true;
    });
    expect(await service.OpenAppFromChat({ AppNameOrID: 'Inbox' })).toBe(false);
    expect(raiseEventSpy).not.toHaveBeenCalled();
  });

  it('prevents a stale opener redirect from activating Inbox when superseded by ForceEntityForm or OpenView (R2 H1)', async () => {
    @RegisterClassEx(BaseEntityRecordOpener, { key: 'MJ: Inbox Threads', priority: 100 })
    class RedirectOpener extends BaseEntityRecordOpener {
      public override Open(nav: NavigationService): Promise<boolean> {
        return nav.SwitchToApp(INBOX_APP_ID, 'Inbox');
      }
    }
    expect(RedirectOpener).toBeDefined();

    const { service, appManager } = createHarness();
    const setActiveAppSpy = vi.spyOn(appManager, 'SetActiveApp');

    service.OpenEntityRecord('MJ: Inbox Threads', CompositeKey.FromID('T1'));
    service.OpenEntityRecord('MJ: Inbox Threads', CompositeKey.FromID('T2'), { ForceEntityForm: true });

    await flushMicrotasks();
    expect(setActiveAppSpy).not.toHaveBeenCalledWith(INBOX_APP_ID);

    // Also superseded by OpenView
    setActiveAppSpy.mockClear();
    service.OpenEntityRecord('MJ: Inbox Threads', CompositeKey.FromID('T3'));
    service.OpenView('V-1', 'All Users');
    await flushMicrotasks();
    expect(setActiveAppSpy).not.toHaveBeenCalledWith(INBOX_APP_ID);
  });

  it('never activates a tab that was closed while GetNavItems was in flight (R2 M1)', async () => {
    const { service, manager, appManager } = createHarness();
    await service.SwitchToApp(INBOX_APP_ID, 'Inbox');
    const staleTabId = manager.GetActiveTabId()!;
    service.OpenView('V1', 'Other', { forceNewTab: true });

    const inboxApp = appManager.GetAppById(INBOX_APP_ID)!;
    const origGetNavItems = inboxApp.GetNavItems.bind(inboxApp);
    inboxApp.GetNavItems = async () => {
      manager.CloseTab(staleTabId);
      return origGetNavItems();
    };

    const switched = await service.SwitchToApp(INBOX_APP_ID, 'Inbox', { thread: 'T1' });
    expect(switched).toBe(true);
    expect(manager.GetTab(staleTabId)).toBeUndefined();
    expect(manager.GetActiveTabId()).not.toBe(staleTabId);
    expect(manager.GetTab(manager.GetActiveTabId()!)?.configuration?.['queryParams']).toEqual({ thread: 'T1' });
  });

  it('keeps BeforeNavigate$ guard veto terminal even when the opener throws afterward (R2 M2)', async () => {
    @RegisterClassEx(BaseEntityRecordOpener, { key: 'MJ: Inbox Threads', priority: 100 })
    class ThrowingAfterVetoOpener extends BaseEntityRecordOpener {
      public override async Open(nav: NavigationService): Promise<boolean> {
        await nav.SwitchToApp(INBOX_APP_ID, 'Inbox');
        throw new Error('after veto');
      }
    }
    expect(ThrowingAfterVetoOpener).toBeDefined();

    const { service, manager } = createHarness();
    service.BeforeNavigate$.subscribe(e => {
      if (e.Target.Kind === 'nav-item') {
        e.Cancel = true;
      }
    });

    service.OpenEntityRecord('MJ: Inbox Threads', CompositeKey.FromID('T1'));
    await flushMicrotasks();

    expect(manager.GetConfiguration()?.tabs).toHaveLength(0);
  });

  it('OpenAppFromChat rejects unknown explicit NavItemName with warning instead of silently opening default tab (R2 M4)', async () => {
    const { service, appManager } = createHarness();
    const setActiveAppSpy = vi.spyOn(appManager, 'SetActiveApp');
    const raiseEventSpy = vi.spyOn(MJGlobal.Instance, 'RaiseEvent').mockImplementation(() => undefined);

    const switched = await service.OpenAppFromChat({
      AppNameOrID: 'Inbox',
      NavItemName: 'NoSuchPage',
      QueryParams: { view: 'calendar' },
    });

    expect(switched).toBe(false);
    expect(setActiveAppSpy).not.toHaveBeenCalled();
    expect(raiseEventSpy).toHaveBeenCalledWith(expect.objectContaining({
      args: expect.objectContaining({ style: 'warning' }),
    }));
  });

  it('OpenAppFromChat replaces conflicting stale view=calendar query params when opening a thread chip (R2 M5)', async () => {
    const { service, manager } = createHarness();
    await service.SwitchToApp(INBOX_APP_ID, 'Inbox', { view: 'calendar' });
    expect(manager.GetAppTabs(INBOX_APP_ID)[0].configuration?.['queryParams']).toEqual({ view: 'calendar' });

    const switched = await service.OpenAppFromChat({
      AppNameOrID: 'Inbox',
      NavItemName: 'Inbox',
      QueryParams: { thread: 'T1' },
    });

    expect(switched).toBe(true);
    expect(manager.GetAppTabs(INBOX_APP_ID)[0].configuration?.['queryParams']).toEqual({ thread: 'T1' });
  });

  it('prevents delayed record-name resolution from retitling a reused preview tab and stops stale assertRecordActivation (R3 M1)', async () => {
    SetRecordOpenStyle('classic');
    try {
      const { service, manager } = createHarness();
      let resolveName!: (name: string) => void;
      const namePromise = new Promise<string>(resolve => { resolveName = resolve; });
      const providerA = {
        EntityByName: (name: string) => ({ Name: name, DisplayName: name }),
        GetCachedRecordNameOnlyIfCached: () => undefined,
        GetEntityRecordName: () => namePromise,
      };
      const providerB = {
        EntityByName: (name: string) => ({ Name: name, DisplayName: name }),
        GetCachedRecordNameOnlyIfCached: () => 'Todays Task',
      };

      const firstTabId = service.OpenEntityRecord('MJ: Users', CompositeKey.FromID('u-1'), {
        Provider: providerA as unknown as import('@memberjunction/core').IMetadataProvider,
      });
      const secondTabId = service.OpenEntityRecord('MJ: Tasks', CompositeKey.FromID('t-2'), {
        Provider: providerB as unknown as import('@memberjunction/core').IMetadataProvider,
      });
      expect(secondTabId).toBe(firstTabId);
      const titleBefore = manager.GetTab(secondTabId)?.title;

      resolveName('Alice');
      await flushMicrotasks();
      expect(manager.GetTab(secondTabId)?.title).toBe(titleBefore);
    } finally {
      SetRecordOpenStyle('records');
    }

    // Records mode: assertRecordActivation timer from older record must not steal focus from newer OpenView
    const { service, manager } = createHarness();
    const recTabId = service.OpenEntityRecord('MJ: Users', CompositeKey.FromID('u-99'));
    const viewTabId = service.OpenView('v-1', 'All Users', { forceNewTab: true });
    await new Promise(resolve => setTimeout(resolve, 15));
    expect(recTabId).not.toBe(viewTabId);
    expect(manager.GetActiveTabId()).toBe(viewTabId);
  });

  it('aborts prior pending navigation when a newer navigation is vetoed and respects reentrant guards (R3 M2)', async () => {
    const { service, manager, appManager } = createHarness();
    let resolveNavItems: ((items: NavItem[]) => void) | undefined;
    const inboxApp = appManager.GetAppById(INBOX_APP_ID)!;
    inboxApp.GetNavItems = () => new Promise<NavItem[]>(resolve => { resolveNavItems = resolve; });

    // Start Inbox nav, let resolveMovedNavItem settle so GetNavItems() is in flight, then veto OpenView
    const setActiveAppSpy = vi.spyOn(appManager, 'SetActiveApp');
    const inboxPromise = service.OpenAppFromChat({ AppNameOrID: 'Inbox', NavItemName: 'Inbox' });
    await flushMicrotasks();

    const sub = service.BeforeNavigate$.subscribe(e => {
      if (e.Target.Kind === 'view') {
        e.Cancel = true;
      }
    });
    expect(service.OpenView('v-vetoed', 'Vetoed View')).toBe('');
    sub.unsubscribe();

    expect(resolveNavItems).toBeDefined();
    resolveNavItems!([{ Label: 'Inbox', Icon: 'fa-solid fa-envelope', ResourceType: 'Custom', DriverClass: 'InboxDashboardResource' }]);
    expect(await inboxPromise).toBe(false);
    expect(setActiveAppSpy).not.toHaveBeenCalledWith(INBOX_APP_ID);

    // Reentrant guard opening a newer view during OpenNavItemByName stops the outer call from reclaiming focus
    const homeApp = appManager.GetAppById(HOME_APP_ID)!;
    homeApp.GetNavItems = async () => [{ Label: 'Home', Icon: 'fa-solid fa-house', ResourceType: 'Custom', DriverClass: 'HomeDashboard' }];
    let viewTabId = '';
    const reentrantSub = service.BeforeNavigate$.subscribe(e => {
      if (e.Target.Kind === 'nav-item-by-name') {
        viewTabId = service.OpenView('v-reentrant', 'Reentrant View');
      }
    });
    const navResult = await service.OpenNavItemByName('Home', undefined, HOME_APP_ID);
    reentrantSub.unsubscribe();

    expect(navResult).toBeNull();
    expect(manager.GetActiveTabId()).toBe(viewTabId);
  });

  it('SwitchToApp returns false if a subscriber closes the destination tab during query-param delivery (R3 M3)', async () => {
    const { service, manager } = createHarness();
    // Open a pinned Home view tab first so closing the Inbox tab removes it instead of hitting last-tab retention
    service.OpenView('v-keep', 'Keep Open', { forceNewTab: true, pinTab: true });

    let closed = false;
    const sub = manager.Configuration.subscribe(cfg => {
      if (closed) {
        return;
      }
      const inboxTab = cfg?.tabs.find(t => t.applicationId === INBOX_APP_ID && t.configuration?.['queryParams']);
      if (inboxTab) {
        closed = true;
        manager.CloseTab(inboxTab.id);
      }
    });

    const switched = await service.SwitchToApp(INBOX_APP_ID, 'Inbox', { thread: 'T1' });
    sub.unsubscribe();

    expect(closed).toBe(true);
    expect(switched).toBe(false);
    expect(manager.GetAppTabs(INBOX_APP_ID)).toHaveLength(0);
  });

  it('ReturnToRecordSource fallback branch does not deliver stale query params onto an intervening view tab (R5 M3)', async () => {
    const { service, manager, appManager } = createHarness();
    const inboxApp = appManager.GetAppById(INBOX_APP_ID)!;
    let releaseNavItems!: () => void;
    const gate = new Promise<void>(resolve => { releaseNavItems = resolve; });
    inboxApp.GetNavItems = async () => {
      await gate;
      return [{ Label: 'Inbox', Icon: 'fa-solid fa-envelope', ResourceType: 'Custom', DriverClass: 'InboxDashboardResource' }];
    };

    const notifySpy = vi.spyOn(service, 'NotifyQueryParamsChanged');

    const returnPromise = service.ReturnToRecordSource({
      sourceAppId: INBOX_APP_ID,
      sourceNavItemName: 'Inbox',
      sourceQueryParams: { view: 'calendar' },
    });
    await flushMicrotasks();

    // Newer navigation opens a Home view tab while ReturnToRecordSource's SwitchToApp is suspended
    const viewTabId = service.OpenView('v-intervene', 'Intervening View', { forceNewTab: true });
    releaseNavItems();
    await returnPromise;

    expect(manager.GetActiveTabId()).toBe(viewTabId);
    expect(notifySpy).not.toHaveBeenCalledWith(viewTabId, expect.anything(), expect.anything());
  });

  it('CancelPendingNavigation, org-disabled rollback, null CreateDefaultTab, and external AbortSignal all hold navigation invariants (R6 H1/M1/M3/L3)', async () => {
    // 1. H1: Direct tab selection (CancelPendingNavigation) supersedes a suspended OpenAppFromChat
    {
      const { service, manager, appManager } = createHarness();
      const inboxApp = appManager.GetAppById(INBOX_APP_ID)!;
      let releaseNavItems!: () => void;
      inboxApp.GetNavItems = () => new Promise<NavItem[]>(resolve => {
        releaseNavItems = () => resolve([{ Label: 'Inbox', Icon: 'fa-solid fa-envelope', ResourceType: 'Custom', DriverClass: 'InboxDashboardResource' }]);
      });
      const existingTab = service.OpenView('v-stay', 'Stay Here', { forceNewTab: true });

      const pending = service.OpenAppFromChat({ AppNameOrID: 'Inbox', NavItemName: 'Inbox' });
      await flushMicrotasks();

      // User directly clicks an existing workspace tab
      service.CancelPendingNavigation();
      manager.SetActiveTab(existingTab);

      releaseNavItems();
      expect(await pending).toBe(false);
      expect(manager.GetActiveTabId()).toBe(existingTab);
      expect(manager.GetAppTabs(INBOX_APP_ID)).toHaveLength(0);
    }

    // 2. M1: Org-disabled app whose SetActiveApp rolls back must not receive tabs and OpenAppFromChat returns false
    {
      const { service, manager, appManager } = createHarness();
      const homeApp = appManager.GetAppById(HOME_APP_ID)!;
      await appManager.SetActiveApp(HOME_APP_ID);
      const originalSetActiveApp = appManager.SetActiveApp;
      appManager.SetActiveApp = vi.fn(async (id: string) => {
        if (id === INBOX_APP_ID) {
          // Simulate org-disable during OnActivate: Home remains active and Inbox is not activated
          return;
        }
        await originalSetActiveApp(id);
      });

      const opened = await service.OpenAppFromChat({ AppNameOrID: 'Inbox', NavItemName: 'Inbox' });
      expect(opened).toBe(false);
      expect(appManager.GetActiveApp()?.ID).toBe(homeApp.ID);
      expect(manager.GetAppTabs(INBOX_APP_ID)).toHaveLength(0);
    }

    // 3. M3: CreateDefaultTab returning null must not leave activeApp pointing at the failed app
    {
      const { service, manager, appManager } = createHarness();
      const inboxApp = appManager.GetAppById(INBOX_APP_ID)!;
      await appManager.SetActiveApp(HOME_APP_ID);
      inboxApp.CreateDefaultTab = vi.fn(async () => null as unknown as ReturnType<typeof inboxApp.CreateDefaultTab>);

      const switched = await service.SwitchToApp(INBOX_APP_ID);
      expect(switched).toBe(false);
      expect(appManager.GetActiveApp()?.ID).toBe(HOME_APP_ID);
      expect(manager.GetAppTabs(INBOX_APP_ID)).toHaveLength(0);
    }

    // 4. L3: Aborting an external AbortSignal mid-flight halts SwitchToApp before tab mutation
    {
      const { service, manager, appManager } = createHarness();
      const inboxApp = appManager.GetAppById(INBOX_APP_ID)!;
      let releaseNavItems!: () => void;
      inboxApp.GetNavItems = () => new Promise<NavItem[]>(resolve => {
        releaseNavItems = () => resolve([{ Label: 'Inbox', Icon: 'fa-solid fa-envelope', ResourceType: 'Custom', DriverClass: 'InboxDashboardResource' }]);
      });
      const externalAbort = new AbortController();
      const switchedPromise = service.SwitchToApp(INBOX_APP_ID, 'Inbox', { view: 'calendar' }, {
        CancelSignal: externalAbort.signal,
        RequireNavItemMatch: true,
      });
      await flushMicrotasks();

      externalAbort.abort();
      releaseNavItems();
      expect(await switchedPromise).toBe(false);
      expect(manager.GetAppTabs(INBOX_APP_ID)).toHaveLength(0);
    }
  });

  it('guards ReturnToRecordSource exact-tab activation, SwitchToAppHome tab targeting, and external abort propagation (R7 M1/L3/L5)', async () => {
    // 1. M1: ReturnToRecordSource exact-tab path does not activate a tab whose app failed to activate
    {
      const { service, manager, appManager } = createHarness();
      const inboxTab = manager.OpenTab({
        ApplicationId: INBOX_APP_ID,
        Title: 'Inbox',
        Configuration: { resourceType: 'Custom', driverClass: 'InboxDashboardResource', navItemName: 'Inbox' },
        IsPinned: true,
      }, 'var(--mj-brand-primary)');
      const homeTab = service.OpenView('v-home', 'Home View', { forceNewTab: true });
      await appManager.SetActiveApp(HOME_APP_ID);

      // Simulate org-disable rejection on SetActiveApp(INBOX_APP_ID)
      const origSetActive = appManager.SetActiveApp;
      appManager.SetActiveApp = vi.fn(async (id: string) => {
        if (id === INBOX_APP_ID) return;
        await origSetActive(id);
      });

      await service.ReturnToRecordSource({
        sourceAppId: INBOX_APP_ID,
        sourceTabId: inboxTab,
        sourceNavItemName: 'Inbox',
      });
      expect(manager.GetActiveTabId()).toBe(homeTab);
    }

    // 2. L3: Aborting an external AbortSignal while SetActiveApp is suspended calls CancelPendingAppSwitch
    {
      const { service, appManager } = createHarness();
      const cancelPendingSpy = vi.fn();
      (appManager as unknown as { CancelPendingAppSwitch: ReturnType<typeof vi.fn> }).CancelPendingAppSwitch = cancelPendingSpy;
      let releaseActivate!: () => void;
      appManager.SetActiveApp = vi.fn(() => new Promise<void>(resolve => { releaseActivate = resolve; }));

      const externalAbort = new AbortController();
      const switched = service.SwitchToApp(INBOX_APP_ID, 'Inbox', undefined, {
        CancelSignal: externalAbort.signal,
        RequireNavItemMatch: true,
      });
      await flushMicrotasks();

      cancelPendingSpy.mockClear();
      externalAbort.abort();
      expect(cancelPendingSpy).toHaveBeenCalledTimes(1);
      releaseActivate();
      expect(await switched).toBe(false);
    }

    // 3. L5: SwitchToAppHome clears params strictly on its resolved destination tab, never another tab
    {
      const { service, manager } = createHarness();
      const otherTab = service.OpenView('v-other', 'Other Tab', { forceNewTab: true, pinTab: true });
      manager.UpdateTabConfiguration(otherTab, { queryParams: { filter: 'keep-me' } });
      const notifySpy = vi.spyOn(service, 'NotifyQueryParamsChanged');
      await service.SwitchToAppHome(INBOX_APP_ID);
      expect(manager.GetTab(otherTab)?.configuration?.['queryParams']).toEqual({ filter: 'keep-me' });
      expect(notifySpy).not.toHaveBeenCalledWith(otherTab, expect.anything(), expect.anything());
    }

    // 4. M2 (R9): Non-strict SwitchToApp preflights GetNavItems before SetActiveApp so cancellation leaves previous app active
    {
      const { service, appManager } = createHarness();
      await appManager.SetActiveApp(HOME_APP_ID);
      const inboxApp = appManager.GetAppById(INBOX_APP_ID)!;
      const setActiveAppSpy = vi.spyOn(appManager, 'SetActiveApp');
      let releaseNav!: () => void;
      inboxApp.GetNavItems = () => new Promise<NavItem[]>(r => { releaseNav = () => r([{ Label: 'Inbox', Icon: 'fa-solid fa-envelope', ResourceType: 'Custom', DriverClass: 'InboxDashboardResource' }]); });

      const pending = service.SwitchToApp(INBOX_APP_ID, 'Inbox');
      await flushMicrotasks();
      service.CancelPendingNavigation();
      releaseNav();

      expect(await pending).toBe(false);
      expect(setActiveAppSpy).not.toHaveBeenCalledWith(INBOX_APP_ID);
      expect(appManager.GetActiveApp()?.ID).toBe(HOME_APP_ID);
    }

    // 5. L1 (R9): Synchronous abort listener starting a newer navigation supersedes the outer handle cleanly
    {
      const { service } = createHarness();
      const first = service.BeginBeforeNavigate({ Kind: 'nav-item', AppId: HOME_APP_ID, Label: 'First' });
      let reentrant!: ReturnType<NavigationService['BeginBeforeNavigate']>;
      first.Signal.addEventListener('abort', () => {
        reentrant = service.BeginBeforeNavigate({ Kind: 'nav-item', AppId: INBOX_APP_ID, Label: 'Reentrant' });
      }, { once: true });

      const outer = service.BeginBeforeNavigate({ Kind: 'nav-item', AppId: HOME_APP_ID, Label: 'Outer' });
      expect(first.IsStale()).toBe(true);
      expect(outer.IsStale()).toBe(true);
      expect(reentrant.IsStale()).toBe(false);
    }
  });
});
