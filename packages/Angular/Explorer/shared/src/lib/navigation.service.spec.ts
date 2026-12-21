/**
 * Specification tests for NavigationService.ObserveTabQueryParams operator ordering
 * and per-subscription hidden-to-visible return behavior across shared tab reuse.
 */
import { describe, it, expect, vi } from 'vitest';
import { Subject } from 'rxjs';
import { WorkspaceStateManager, CreateDefaultWorkspaceConfiguration } from '@memberjunction/ng-base-application';
import type { NavItem, WorkspaceTab } from '@memberjunction/ng-base-application';
import { ResourceData } from '@memberjunction/core-entities';
import { NavigationService } from './navigation.service';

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
  Metadata: class {},
  CompositeKey: class {},
  StartupManager: { Instance: {} },
  LogError: vi.fn(),
  LogStatus: vi.fn(),
}));
vi.mock('@memberjunction/core-entities', () => ({
  ResourceData: class {
    ResourceTypeID = '';
    ResourceRecordID = '';
    Configuration: Record<string, unknown> = {};
    constructor(data?: Record<string, unknown>) {
      if (data) Object.assign(this, data);
    }
  },
  UserInfoEngine: { Instance: {} },
  DashboardEngine: { Instance: {} },
}));
vi.mock('@memberjunction/global', () => ({
  UUIDsEqual: (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && a.toLowerCase() === b.toLowerCase(),
  GetGlobalObjectStore: () => ({}),
  MJGlobal: { Instance: {} },
  MJEventType: {},
}));

interface SpecApp {
  ID: string;
  Name: string;
  GetColor(): string;
}

const makeApp = (ID: string, Name: string, color: string): SpecApp => ({ ID, Name, GetColor: () => color });

const HOME = makeApp('A0000000-0000-4000-8000-00000000000A', 'Home', 'var(--mj-brand-primary)');
const DASHBOARDS = makeApp('A0000000-0000-4000-8000-00000000000D', 'Dashboards', 'var(--mj-status-info)');
const DASHBOARD_ID = 'D0000000-0000-4000-8000-000000000001';
const OTHER_DASHBOARD_ID = 'D0000000-0000-4000-8000-000000000002';

const HOME_NAV_ITEM: NavItem = { Label: 'Home', ResourceType: 'Custom', DriverClass: 'HomeDashboard', isDefault: true };
const LIBRARY_NAV_ITEM: NavItem = { Label: 'Library', ResourceType: 'Custom', DriverClass: 'DashboardBrowserResource', isDefault: true };

function createService(): { service: NavigationService; manager: WorkspaceStateManager } {
  const manager = new WorkspaceStateManager();
  manager.UpdateConfiguration(CreateDefaultWorkspaceConfiguration());
  const apps = [HOME, DASHBOARDS];
  const service = Object.create(NavigationService.prototype) as NavigationService;
  Object.assign(service, {
    dashboardEditModeRequests: new Subject<string>(),
    workspaceManager: manager,
    appManager: {
      GetAppByName: (name: string) => apps.find((a) => a.Name === name),
      GetAppById: (id: string) => apps.find((a) => a.ID.toLowerCase() === id.toLowerCase()),
      GetActiveApp: () => HOME,
    },
    shiftKeyPressed: false,
  });
  return { service, manager };
}

function getTab(manager: WorkspaceStateManager, tabId: string): WorkspaceTab {
  const tab = manager.GetTab(tabId);
  if (!tab) {
    throw new Error(`No tab ${tabId}`);
  }
  return tab;
}

function ownerFor(tab: WorkspaceTab): ResourceData {
  const config = tab.configuration ?? {};
  const recordId = typeof config['recordId'] === 'string' ? config['recordId'] : tab.resourceRecordId || '';
  return new ResourceData({
    ResourceRecordID: recordId,
    Configuration: {
      ...config,
      applicationId: tab.applicationId,
      resourceTypeDriverClass: config['driverClass'],
      tabId: tab.id,
    },
  });
}

function replaceTab(
  manager: WorkspaceStateManager,
  tabId: string,
  applicationId: string,
  navItem: NavItem,
  queryParams: Record<string, string>
): void {
  const config = manager.GetConfiguration();
  manager.UpdateConfiguration({
    ...config,
    tabs: config.tabs.map((tab) =>
      tab.id === tabId
        ? {
            ...tab,
            applicationId,
            title: navItem.Label,
            configuration: {
              resourceType: navItem.ResourceType,
              driverClass: navItem.DriverClass,
              appId: applicationId,
              navItemName: navItem.Label,
              queryParams,
            },
          }
        : tab
    ),
  });
}

describe('NavigationService.ObserveTabQueryParams operator ordering', () => {
  it('re-notifies resource A on A -> B -> A with equal non-empty query params', () => {
    const { service, manager } = createService();
    const tabId = service.OpenNavItem(HOME.ID, HOME_NAV_ITEM, HOME.GetColor());
    const params = { dashboard: DASHBOARD_ID };
    service.UpdateTabQueryParams(tabId, params);

    const received: Record<string, string>[] = [];
    service.ObserveTabQueryParams(tabId, ownerFor(getTab(manager, tabId))).subscribe((p) => received.push(p));
    expect(received).toEqual([params]);

    replaceTab(manager, tabId, DASHBOARDS.ID, LIBRARY_NAV_ITEM, params);
    expect(received).toHaveLength(1);

    replaceTab(manager, tabId, HOME.ID, HOME_NAV_ITEM, params);
    expect(received).toEqual([params, params]);
  });

  it('re-notifies resource A on A(P1) -> B(P2) -> A(P2) and A({}) -> B({}) -> A({})', () => {
    const { service, manager } = createService();
    const tabId = service.OpenNavItem(HOME.ID, HOME_NAV_ITEM, HOME.GetColor());
    const p1 = { dashboard: DASHBOARD_ID };
    const p2 = { dashboard: OTHER_DASHBOARD_ID };
    service.UpdateTabQueryParams(tabId, p1);

    const received: Record<string, string>[] = [];
    service.ObserveTabQueryParams(tabId, ownerFor(getTab(manager, tabId))).subscribe((p) => received.push(p));
    expect(received).toEqual([p1]);

    replaceTab(manager, tabId, DASHBOARDS.ID, LIBRARY_NAV_ITEM, p2);
    expect(received).toHaveLength(1);

    replaceTab(manager, tabId, HOME.ID, HOME_NAV_ITEM, p2);
    expect(received).toEqual([p1, p2]);

    const emptyTabService = createService();
    const emptyTabId = emptyTabService.service.OpenNavItem(HOME.ID, HOME_NAV_ITEM, HOME.GetColor());
    const emptyReceived: Record<string, string>[] = [];
    emptyTabService.service
      .ObserveTabQueryParams(emptyTabId, ownerFor(getTab(emptyTabService.manager, emptyTabId)))
      .subscribe((p) => emptyReceived.push(p));
    expect(emptyReceived).toEqual([{}]);

    emptyTabService.service.OpenNavItem(DASHBOARDS.ID, LIBRARY_NAV_ITEM, DASHBOARDS.GetColor());
    expect(emptyReceived).toHaveLength(1);

    emptyTabService.service.OpenNavItem(HOME.ID, HOME_NAV_ITEM, HOME.GetColor());
    expect(emptyReceived).toEqual([{}, {}]);
  });

  it('keeps consecutive identical param emissions deduplicated for the same visible owner', () => {
    const { service, manager } = createService();
    const tabId = service.OpenNavItem(HOME.ID, HOME_NAV_ITEM, HOME.GetColor());
    const params = { dashboard: DASHBOARD_ID };
    service.UpdateTabQueryParams(tabId, params);

    const received: Record<string, string>[] = [];
    service.ObserveTabQueryParams(tabId, ownerFor(getTab(manager, tabId))).subscribe((p) => received.push(p));
    expect(received).toEqual([params]);

    service.UpdateTabQueryParams(tabId, params);
    manager.UpdateTabTitle(tabId, 'Home Renamed');
    service.UpdateTabQueryParams(tabId, { dashboard: DASHBOARD_ID });

    expect(received).toEqual([params]);
  });

  it('preserves ownerless observer deduplication across resource switches with equal params', () => {
    const { service, manager } = createService();
    const tabId = service.OpenNavItem(HOME.ID, HOME_NAV_ITEM, HOME.GetColor());
    const params = { dashboard: DASHBOARD_ID };
    service.UpdateTabQueryParams(tabId, params);

    const received: Record<string, string>[] = [];
    service.ObserveTabQueryParams(tabId).subscribe((p) => received.push(p));
    expect(received).toEqual([params]);

    replaceTab(manager, tabId, DASHBOARDS.ID, LIBRARY_NAV_ITEM, params);
    replaceTab(manager, tabId, HOME.ID, HOME_NAV_ITEM, params);

    expect(received).toEqual([params]);
  });

  it('skips transient empty params on hidden-to-visible return while emitting visible clears', () => {
    const { service, manager } = createService();
    const tabId = service.OpenNavItem(HOME.ID, HOME_NAV_ITEM, HOME.GetColor());
    const params = { dashboard: DASHBOARD_ID };
    service.UpdateTabQueryParams(tabId, params);

    const received: Record<string, string>[] = [];
    service.ObserveTabQueryParams(tabId, ownerFor(getTab(manager, tabId))).subscribe((p) => received.push(p));
    expect(received).toEqual([params]);

    service.OpenNavItem(DASHBOARDS.ID, LIBRARY_NAV_ITEM, DASHBOARDS.GetColor());
    service.OpenNavItem(HOME.ID, HOME_NAV_ITEM, HOME.GetColor());
    expect(received).toEqual([params]);

    manager.UpdateTabConfiguration(tabId, { queryParams: params });
    expect(received).toEqual([params, params]);

    service.UpdateTabQueryParams(tabId, { dashboard: null });
    expect(received).toEqual([params, params, {}]);
  });
});
