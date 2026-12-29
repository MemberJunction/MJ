/**
 * Tests for NavigationService's synchronous cancelable BeforeNavigate$ hook across all
 * 10 public Open* methods and CheckBeforeNavigate().
 */
import { describe, it, expect, vi } from 'vitest';
import { Subject } from 'rxjs';
import { WorkspaceStateManager, CreateDefaultWorkspaceConfiguration } from '@memberjunction/ng-base-application';
import type { NavItem } from '@memberjunction/ng-base-application';
import { CompositeKey } from '@memberjunction/core';
import { NavigationService, type BeforeNavigateEvent } from '../navigation.service';

vi.mock(import('@angular/core'), async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    Directive:
      () =>
      <T>(target: T) =>
        target,
    Injectable:
      () =>
      <T>(target: T) =>
        target,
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
      EntityByName: () => ({ DisplayName: 'Contact', Name: 'Contacts' }),
      GetCachedRecordNameOnlyIfCached: () => 'Ada Lovelace',
    },
  },
  CompositeKey: class {
    KeyValuePairs: Array<{ FieldName: string; Value: string }>;
    constructor(pairs?: Array<{ FieldName: string; Value: string }>) {
      this.KeyValuePairs = pairs ?? [{ FieldName: 'ID', Value: 'rec-1' }];
    }
    ToURLSegment(): string {
      return this.KeyValuePairs[0]?.Value ?? 'rec-1';
    }
    static FromURLSegment() {
      return { KeyValuePairs: [{ FieldName: 'ID', Value: 'rec-1' }], ToURLSegment: () => 'rec-1' };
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
vi.mock('@memberjunction/global', () => ({
  UUIDsEqual: (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && a.toLowerCase() === b.toLowerCase(),
  NormalizeUUID: (id: string) => id.toLowerCase(),
  GetGlobalObjectStore: () => ({}),
  MJGlobal: { Instance: {} },
  MJEventType: {},
}));

interface TestApp {
  ID: string;
  Name: string;
  GetColor(): string;
  GetNavItems(): Promise<NavItem[]>;
}

const HOME_NAV_ITEM: NavItem = { Label: 'Home', ResourceType: 'Custom', DriverClass: 'HomeDashboard', isDefault: true };
const TARGET_NAV_ITEM: NavItem = { Label: 'X', ResourceType: 'Custom', DriverClass: 'TargetResource', isDefault: true };

const HOME_APP: TestApp = {
  ID: 'A0000000-0000-4000-8000-00000000000A',
  Name: 'Home',
  GetColor: () => 'var(--mj-brand-primary)',
  GetNavItems: async () => [HOME_NAV_ITEM],
};

const APP_B: TestApp & { CreateDefaultTab(): Promise<{ ApplicationId: string; Title: string; Configuration: Record<string, unknown>; IsPinned: boolean }> } = {
  ID: 'B0000000-0000-4000-8000-00000000000B',
  Name: 'TargetApp',
  GetColor: () => 'var(--mj-status-info)',
  GetNavItems: async () => [TARGET_NAV_ITEM],
  CreateDefaultTab: async () => ({
    ApplicationId: 'B0000000-0000-4000-8000-00000000000B',
    Title: 'X',
    Configuration: { resourceType: 'Custom', driverClass: 'TargetResource', navItemName: 'X' },
    IsPinned: false,
  }),
};

function createHarness(): {
  service: NavigationService;
  manager: WorkspaceStateManager;
  openTabSpy: ReturnType<typeof vi.spyOn>;
  openTabForcedSpy: ReturnType<typeof vi.spyOn>;
  setActiveTabSpy: ReturnType<typeof vi.spyOn>;
  setActiveAppSpy: ReturnType<typeof vi.fn>;
  getActiveAppId: () => string;
} {
  const manager = new WorkspaceStateManager();
  manager.UpdateConfiguration(CreateDefaultWorkspaceConfiguration());
  const openTabSpy = vi.spyOn(manager, 'OpenTab');
  const openTabForcedSpy = vi.spyOn(manager, 'OpenTabForced');
  const setActiveTabSpy = vi.spyOn(manager, 'SetActiveTab');
  const apps = [HOME_APP, APP_B];
  let activeApp: TestApp = HOME_APP;
  const setActiveAppSpy = vi.fn(async (id: string) => {
    const found = apps.find((a) => a.ID.toLowerCase() === id.toLowerCase());
    if (found) {
      activeApp = found;
    }
  });

  const service = Object.create(NavigationService.prototype) as NavigationService;
  Object.assign(service, {
    dashboardEditModeRequests: new Subject<string>(),
    beforeNavigate$: new Subject<BeforeNavigateEvent>(),
    queryParamChanged$: new Subject(),
    workspaceManager: manager,
    appManager: {
      GetAppByName: (name: string) => apps.find((a) => a.Name === name),
      GetAppById: (id: string) => apps.find((a) => a.ID.toLowerCase() === id.toLowerCase()),
      GetAllApps: () => apps,
      GetActiveApp: () => activeApp,
      SetActiveApp: setActiveAppSpy,
    },
    shiftKeyPressed: false,
    ShiftClickOpensNewTab: true,
  });
  return {
    service,
    manager,
    openTabSpy,
    openTabForcedSpy,
    setActiveTabSpy,
    setActiveAppSpy,
    getActiveAppId: () => activeApp.ID,
  };
}

function makeKey(): CompositeKey {
  return new CompositeKey([{ FieldName: 'ID', Value: 'rec-1' }]);
}

describe('NavigationService.BeforeNavigate$', () => {
  it('allows all 10 Open* methods when no handler cancels', async () => {
    const { service, manager } = createHarness();
    const seenKinds: string[] = [];
    service.BeforeNavigate$.subscribe((event) => {
      seenKinds.push(event.Target.Kind);
    });

    expect(service.OpenNavItem(HOME_APP.ID, HOME_NAV_ITEM, HOME_APP.GetColor())).toBeTruthy();
    expect(service.OpenEntityRecord('Contacts', makeKey())).toBeTruthy();
    expect(service.OpenView('view-1', 'My View')).toBeTruthy();
    expect(service.OpenDashboard('dash-1', 'Exec Dashboard')).toBeTruthy();
    expect(service.OpenArtifact('art-1', 'Spec Doc')).toBeTruthy();
    expect(service.OpenDynamicView('Contacts', "Status='Active'")).toBeTruthy();
    expect(service.OpenQuery('qry-1', 'Active Contacts')).toBeTruthy();
    expect(service.OpenNewEntityRecord('Contacts')).toBeTruthy();
    expect(service.OpenSearch('ada')).toBeTruthy();
    expect(await service.OpenNavItemByName('Home')).toBeTruthy();

    expect(seenKinds).toEqual([
      'nav-item',
      'entity-record',
      'view',
      'dashboard',
      'artifact',
      'dynamic-view',
      'query',
      'new-entity-record',
      'search',
      'nav-item-by-name',
    ]);
    expect(manager.GetConfiguration().tabs.length).toBeGreaterThan(0);
  });

  it('cancels all 10 Open* methods without mutating workspace tabs or emitting twice', async () => {
    const { service, manager, openTabSpy, openTabForcedSpy } = createHarness();
    const events: BeforeNavigateEvent[] = [];
    service.BeforeNavigate$.subscribe((event) => {
      events.push(event);
      event.Cancel = true;
      event.Reason = 'Blocked by host guard';
    });

    expect(service.OpenNavItem(HOME_APP.ID, HOME_NAV_ITEM, HOME_APP.GetColor())).toBe('');
    expect(service.OpenEntityRecord('Contacts', makeKey())).toBe('');
    expect(service.OpenView('view-1', 'My View')).toBe('');
    expect(service.OpenDashboard('dash-1', 'Exec Dashboard')).toBe('');
    expect(service.OpenArtifact('art-1', 'Spec Doc')).toBe('');
    expect(service.OpenDynamicView('Contacts', "Status='Active'")).toBe('');
    expect(service.OpenQuery('qry-1', 'Active Contacts')).toBe('');
    expect(service.OpenNewEntityRecord('Contacts')).toBe('');
    expect(service.OpenSearch('ada')).toBe('');
    expect(await service.OpenNavItemByName('Home')).toBeNull();

    expect(events.map((e) => e.Target.Kind)).toEqual([
      'nav-item',
      'entity-record',
      'view',
      'dashboard',
      'artifact',
      'dynamic-view',
      'query',
      'new-entity-record',
      'search',
      'nav-item-by-name',
    ]);
    expect(events.every((e) => e.Cancel && e.Reason === 'Blocked by host guard')).toBe(true);
    expect(openTabSpy).not.toHaveBeenCalled();
    expect(openTabForcedSpy).not.toHaveBeenCalled();
    expect(manager.GetConfiguration().tabs).toEqual([]);
  });

  it('emits BeforeNavigate$ only once for OpenNavItemByName even when allowed', async () => {
    const { service } = createHarness();
    const events: BeforeNavigateEvent[] = [];
    service.BeforeNavigate$.subscribe((event) => events.push(event));

    const tabId = await service.OpenNavItemByName('Home', { section: 'overview' }, HOME_APP.ID);
    expect(tabId).toBeTruthy();
    expect(events).toHaveLength(1);
    expect(events[0].Target.Kind).toBe('nav-item-by-name');
    expect(events[0].Target.NavItemName).toBe('Home');
    expect(events[0].Target.Configuration).toEqual({ section: 'overview' });
  });

  it('supports direct shell targets via CheckBeforeNavigate', () => {
    const { service } = createHarness();
    const cancelTargets = new Set<string>(['user-menu', 'mobile-nav']);
    service.BeforeNavigate$.subscribe((event) => {
      if (cancelTargets.has(event.Target.Kind)) {
        event.Cancel = true;
      }
    });

    expect(service.CheckBeforeNavigate({ Kind: 'user-menu', Label: 'profile' })).toBe(false);
    expect(service.CheckBeforeNavigate({ Kind: 'mobile-nav', Label: 'search' })).toBe(false);
    expect(service.CheckBeforeNavigate({ Kind: 'logo', AppId: HOME_APP.ID, Label: 'Home' })).toBe(true);
  });

  it('supports custom target kind and skipBeforeNavigate on OpenNavItem', () => {
    const { service } = createHarness();
    const events: BeforeNavigateEvent[] = [];
    service.BeforeNavigate$.subscribe((event) => events.push(event));

    expect(service.OpenNavItem(HOME_APP.ID, HOME_NAV_ITEM, HOME_APP.GetColor(), undefined, 'logo')).toBeTruthy();
    expect(events).toHaveLength(1);
    expect(events[0].Target.Kind).toBe('logo');

    expect(service.OpenNavItem(HOME_APP.ID, HOME_NAV_ITEM, HOME_APP.GetColor(), { skipBeforeNavigate: true })).toBeTruthy();
    expect(events).toHaveLength(1);
  });

  it('cancels SwitchToApp before SetActiveApp and leaves active tab and queryParams untouched', async () => {
    const { service, manager, setActiveAppSpy, openTabSpy, setActiveTabSpy, getActiveAppId } = createHarness();
    const homeTabId = service.OpenNavItem(HOME_APP.ID, HOME_NAV_ITEM, HOME_APP.GetColor(), {
      queryParams: { section: 'overview' },
    });
    setActiveAppSpy.mockClear();
    openTabSpy.mockClear();
    setActiveTabSpy.mockClear();

    const events: BeforeNavigateEvent[] = [];
    service.BeforeNavigate$.subscribe((event) => {
      events.push(event);
      event.Cancel = true;
    });

    const result = await service.SwitchToApp(APP_B.ID, 'X', { record: '1' });

    expect(result).toBe(false);
    expect(events).toHaveLength(1);
    expect(events[0].Target.AppId).toBe(APP_B.ID);
    expect(events[0].Target.NavItemName).toBe('X');
    expect(events[0].Target.Options).toEqual({ queryParams: { record: '1' } });
    expect(getActiveAppId()).toBe(HOME_APP.ID);
    expect(setActiveAppSpy).not.toHaveBeenCalled();
    expect(openTabSpy).not.toHaveBeenCalled();
    expect(setActiveTabSpy).not.toHaveBeenCalled();
    expect(manager.GetActiveTabId()).toBe(homeTabId);
    expect(manager.GetTab(homeTabId)?.configuration?.['queryParams']).toEqual({ section: 'overview' });
  });

  it('emits BeforeNavigate$ exactly once on all allowed SwitchToApp branches', async () => {
    // 1. Opening a new nav item (no existing tab)
    const newNav = createHarness();
    const newNavEvents: BeforeNavigateEvent[] = [];
    newNav.service.BeforeNavigate$.subscribe((e) => newNavEvents.push(e));
    expect(await newNav.service.SwitchToApp(APP_B.ID, 'X', { record: '1' })).toBe(true);
    expect(newNavEvents).toHaveLength(1);
    expect(newNav.getActiveAppId()).toBe(APP_B.ID);
    const bTabId = newNav.manager.GetActiveTabId();
    expect(bTabId).toBeTruthy();
    expect(newNav.manager.GetTab(bTabId!)?.configuration?.['queryParams']).toEqual({ record: '1' });

    // 2. Activating an existing tab for that nav item
    newNavEvents.length = 0;
    expect(await newNav.service.SwitchToApp(APP_B.ID, 'X', { record: '2' })).toBe(true);
    expect(newNavEvents).toHaveLength(1);
    expect(newNav.manager.GetTab(bTabId!)?.configuration?.['queryParams']).toEqual({ record: '2' });

    // 3. Missing nav item falls through to default tab
    newNavEvents.length = 0;
    expect(await newNav.service.SwitchToApp(APP_B.ID, 'NonExistent')).toBe(true);
    expect(newNavEvents).toHaveLength(1);
  });

  it('stops SwitchToAppHome and ReturnToRecordSource without clearing or mutating params when canceled', async () => {
    const { service, manager, setActiveAppSpy, getActiveAppId } = createHarness();
    const homeTabId = service.OpenNavItem(HOME_APP.ID, HOME_NAV_ITEM, HOME_APP.GetColor(), {
      queryParams: { section: 'pinned' },
    });
    const notifySpy = vi.spyOn(service, 'NotifyQueryParamsChanged');
    setActiveAppSpy.mockClear();

    const events: BeforeNavigateEvent[] = [];
    service.BeforeNavigate$.subscribe((event) => {
      events.push(event);
      event.Cancel = true;
    });

    const homeResult = await service.SwitchToAppHome(APP_B.ID);
    expect(homeResult).toBe(false);
    expect(events).toHaveLength(1);
    expect(getActiveAppId()).toBe(HOME_APP.ID);
    expect(setActiveAppSpy).not.toHaveBeenCalled();
    expect(manager.GetTab(homeTabId)?.configuration?.['queryParams']).toEqual({ section: 'pinned' });
    expect(notifySpy).not.toHaveBeenCalled();

    // ReturnToRecordSource fallback (SwitchToApp branch)
    events.length = 0;
    await service.ReturnToRecordSource({
      sourceAppId: APP_B.ID,
      sourceNavItemName: 'X',
      sourceQueryParams: { record: '42' },
    });
    expect(events).toHaveLength(1);
    expect(getActiveAppId()).toBe(HOME_APP.ID);
    expect(manager.GetTab(homeTabId)?.configuration?.['queryParams']).toEqual({ section: 'pinned' });
    expect(notifySpy).not.toHaveBeenCalled();

    // ReturnToRecordSource exact-tab branch
    events.length = 0;
    await service.ReturnToRecordSource({
      sourceAppId: HOME_APP.ID,
      sourceTabId: homeTabId,
      sourceNavItemName: 'Home',
      sourceQueryParams: { section: 'restored' },
    });
    expect(events).toHaveLength(1);
    expect(manager.GetTab(homeTabId)?.configuration?.['queryParams']).toEqual({ section: 'pinned' });
    expect(notifySpy).not.toHaveBeenCalled();
  });
});
