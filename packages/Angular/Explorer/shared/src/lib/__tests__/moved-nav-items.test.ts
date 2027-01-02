/**
 * Nav items that moved to another application: FindMovedNavItem, FindMovedNavItemApp, ResolveMovedNavItem, and
 * NavigationService's SwitchToApp, RetargetMovedNavItemTabs and WatchMovedNavItemTabs against the real
 * WorkspaceStateManager. A request for the old place opens the new one.
 *
 * Mock preamble as in open-dashboard-workspace.test.ts: the Angular decorators have to be inert before
 * NavigationService can be imported.
 */
import { describe, it, expect, vi } from 'vitest';
import type { Mock } from 'vitest';
import { BehaviorSubject } from 'rxjs';
import { LogError } from '@memberjunction/core';
import { BaseApplication, WorkspaceStateManager, CreateDefaultWorkspaceConfiguration } from '@memberjunction/ng-base-application';
import type { NavItem, WorkspaceTab } from '@memberjunction/ng-base-application';
import { NavigationService } from '../navigation.service';
import { FindMovedNavItem, FindMovedNavItemApp, MOVED_NAV_ITEMS, ResolveMovedNavItem, ResolveRetiredApplication } from '../moved-nav-items';
import type { MovedNavItem } from '../moved-nav-items';

vi.mock('@angular/core', async (importOriginal) => {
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
  ResourceData: class {},
  UserInfoEngine: { Instance: {} },
  DashboardEngine: { Instance: {} },
}));
vi.mock('@memberjunction/global', () => ({
  UUIDsEqual: (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && a.toLowerCase() === b.toLowerCase(),
  NormalizeUUID: (id: string | null | undefined) => (id ?? '').trim().toLowerCase(),
  GetGlobalObjectStore: () => ({}),
  MJGlobal: { Instance: {} },
  MJEventType: {},
}));

const navItem = (Label: string, DriverClass: string, isDefault = false): NavItem => ({ Label, ResourceType: 'Custom', DriverClass, isDefault });

/** An application with these nav items. */
const application = (ID: string, Name: string, navItems: NavItem[]): BaseApplication =>
  new BaseApplication({ ID, Name, DefaultNavItems: JSON.stringify(navItems) });

const DATA_EXPLORER_NAV_ITEMS = [navItem('Data', 'DataExplorerResource', true), navItem('Queries', 'QueryBrowserResource')];
const DATA_EXPLORER = application('A0000000-0000-4000-8000-0000000000DE', 'Data Explorer', DATA_EXPLORER_NAV_ITEMS);
const DASHBOARDS = application('A0000000-0000-4000-8000-00000000000D', 'Dashboards', [
  navItem('Library', 'DashboardBrowserResource', true),
  navItem('Categories', 'DashboardsCategoriesResource'),
]);
const LIBRARY_MOVE: MovedNavItem = { FromApplication: 'Data Explorer', FromNavItem: 'Dashboards', ToApplication: 'Dashboards', ToNavItem: 'Library' };
const CHAT_TASKS_MOVE: MovedNavItem = { FromApplication: 'Chat', FromNavItem: 'Tasks', ToApplication: 'Chat', ToNavItem: 'Agent Activity' };
const CHAT_COLLECTIONS_MOVE: MovedNavItem = { FromApplication: 'Chat', FromNavItem: 'Collections', ToApplication: 'Chat', ToNavItem: 'Library' };
const CHAT = application('7A873E1A-692E-43FA-97F8-57D8161A985C', 'Chat', [
  navItem('Conversations', 'ChatConversationsResource', true),
  navItem('Collections', 'ChatCollectionsResource'),
  navItem('Agent Activity', 'ChatTasksResource'),
]);
const CHAT_LIBRARY = application('7A873E1A-692E-43FA-97F8-57D8161A985C', 'Chat', [
  navItem('Conversations', 'ChatConversationsResource', true),
  navItem('Library', 'LibraryResource'),
  navItem('Agent Activity', 'ChatTasksResource'),
]);

/** A Data Explorer that still lists the Dashboards nav item. */
const dataExplorerWithDashboards = (): BaseApplication =>
  application(DATA_EXPLORER.ID, 'Data Explorer', [...DATA_EXPLORER_NAV_ITEMS, navItem('Dashboards', 'DashboardBrowserResource')]);

/**
 * A NavigationService over a real WorkspaceStateManager and an application manager holding `apps`, whose app
 * list is ready when `ready` resolves. `applications$` and `loading$` drive the manager's Applications and Loading.
 */
function createService(
  apps: BaseApplication[],
  ready: Promise<void> = Promise.resolve()
): {
  service: NavigationService;
  manager: WorkspaceStateManager;
  setActiveApp: Mock<(appId: string) => Promise<void>>;
  applications$: BehaviorSubject<BaseApplication[]>;
  loading$: BehaviorSubject<boolean>;
} {
  const manager = new WorkspaceStateManager();
  manager.UpdateConfiguration(CreateDefaultWorkspaceConfiguration());
  const setActiveApp = vi.fn(async (_appId: string): Promise<void> => undefined);
  const applications$ = new BehaviorSubject<BaseApplication[]>([...apps]);
  const loading$ = new BehaviorSubject<boolean>(false);
  const service = Object.create(NavigationService.prototype) as NavigationService;
  const internals = service as unknown as Record<string, unknown>;
  internals['workspaceManager'] = manager;
  internals['appManager'] = {
    GetAllApps: () => apps,
    GetAppById: (id: string) => apps.find((a) => a.ID.toLowerCase() === id.toLowerCase()),
    SetActiveApp: setActiveApp,
    WhenReady: () => ready,
    Applications: applications$,
    Loading: loading$,
  };
  // What the capture-phase mousedown listener would have recorded.
  internals['shiftKeyPressed'] = false;
  return { service, manager, setActiveApp, applications$, loading$ };
}

const activeTab = (manager: WorkspaceStateManager): WorkspaceTab | undefined => manager.GetTab(manager.GetActiveTabId() ?? '');

/** A saved Data Explorer tab of the Dashboards nav item, as the workspace stored it. */
const savedDashboardsTab = (): WorkspaceTab => ({
  id: 'tab-dashboards',
  applicationId: DATA_EXPLORER.ID,
  title: 'Dashboards',
  resourceTypeId: '',
  resourceRecordId: '',
  isPinned: true,
  sequence: 0,
  lastAccessedAt: '2026-10-01T00:00:00.000Z',
  configuration: {
    resourceType: 'Custom',
    driverClass: 'DashboardBrowserResource',
    appName: 'Data Explorer',
    appId: DATA_EXPLORER.ID,
    navItemName: 'Dashboards',
    queryParams: { lib: 'favorites' },
  },
});

/** A saved Data Explorer tab of the Data nav item. */
const savedDataTab = (): WorkspaceTab => ({
  id: 'tab-data',
  applicationId: DATA_EXPLORER.ID,
  title: 'Data',
  resourceTypeId: '',
  resourceRecordId: '',
  isPinned: false,
  sequence: 1,
  lastAccessedAt: '2026-10-01T00:00:00.000Z',
  configuration: {
    resourceType: 'Custom',
    driverClass: 'DataExplorerResource',
    appName: 'Data Explorer',
    appId: DATA_EXPLORER.ID,
    navItemName: 'Data',
  },
});

/** A Dashboards app tab of the Library nav item. */
const libraryTab = (): WorkspaceTab => ({
  id: 'tab-library',
  applicationId: DASHBOARDS.ID,
  title: 'Library',
  resourceTypeId: '',
  resourceRecordId: '',
  isPinned: false,
  sequence: 2,
  lastAccessedAt: '2026-10-02T00:00:00.000Z',
  configuration: {
    resourceType: 'Custom',
    driverClass: 'DashboardBrowserResource',
    appName: 'Dashboards',
    appId: DASHBOARDS.ID,
    navItemName: 'Library',
  },
});

/** Loads a saved workspace with these tabs, the first of them active. */
const loadWorkspace = (manager: WorkspaceStateManager, tabs: WorkspaceTab[]): void =>
  manager.UpdateConfiguration({ ...CreateDefaultWorkspaceConfiguration(), tabs, activeTabId: tabs[0].id });

describe('FindMovedNavItem', () => {
  it.each([
    ['Data Explorer', 'dashboards '],
    ['data explorer', ' Dashboards '],
  ])('returns the Library move for %j and %j', (applicationName, navItemName) => {
    expect(FindMovedNavItem(applicationName, navItemName)).toEqual(LIBRARY_MOVE);
  });

  it.each([
    ['Chat', 'Tasks'],
    ['chat ', ' tasks '],
  ])('returns the Agent Activity move for %j and %j', (applicationName, navItemName) => {
    expect(FindMovedNavItem(applicationName, navItemName)).toEqual(CHAT_TASKS_MOVE);
  });

  it.each([
    ['Chat', 'Collections'],
    ['chat ', ' collections '],
  ])('returns the Chat Library move for %j and %j', (applicationName, navItemName) => {
    expect(FindMovedNavItem(applicationName, navItemName)).toEqual(CHAT_COLLECTIONS_MOVE);
  });

  it('returns null for an application and nav item that did not move', () => {
    expect(FindMovedNavItem('Data Explorer', 'Queries')).toBeNull();
    expect(FindMovedNavItem('Dashboards', 'Dashboards')).toBeNull();
    expect(FindMovedNavItem('Home', 'Dashboards')).toBeNull();
  });

  it('looks only in the moves it is given', () => {
    const moves: MovedNavItem[] = [{ FromApplication: 'Admin', FromNavItem: 'Users', ToApplication: 'People', ToNavItem: 'Directory' }];
    expect(FindMovedNavItem('admin', 'users', moves)).toBe(moves[0]);
    expect(FindMovedNavItem('Data Explorer', 'Dashboards', moves)).toBeNull();
  });
});

describe('FindMovedNavItemApp', () => {
  it('returns the app the nav item moved to, by name without regard to case or outer spaces', () => {
    const dashboards = { ID: 'd', Name: ' dashboards ' };
    expect(FindMovedNavItemApp(LIBRARY_MOVE, [{ ID: 'de', Name: 'Data Explorer' }, dashboards])).toBe(dashboards);
  });

  it('returns undefined when the list does not have that app', () => {
    expect(FindMovedNavItemApp(LIBRARY_MOVE, [{ ID: 'de', Name: 'Data Explorer' }])).toBeUndefined();
  });
});

describe('ResolveMovedNavItem', () => {
  it("returns the move and the user's new app when the old app no longer has the nav item", async () => {
    const resolved = await ResolveMovedNavItem('Data Explorer', 'Dashboards', [DATA_EXPLORER, DASHBOARDS]);
    expect(resolved?.Move).toEqual(LIBRARY_MOVE);
    expect(resolved?.App).toBe(DASHBOARDS);
  });

  it("returns null without reading the old app's nav items when the nav item did not move", async () => {
    const dataExplorer = application(DATA_EXPLORER.ID, 'Data Explorer', DATA_EXPLORER_NAV_ITEMS);
    const getNavItems = vi.spyOn(dataExplorer, 'GetNavItems');

    expect(await ResolveMovedNavItem('Data Explorer', 'Queries', [dataExplorer, DASHBOARDS])).toBeNull();
    expect(getNavItems).not.toHaveBeenCalled();
  });

  it('returns null when the old app still has the nav item or the user lacks the old or the new app', async () => {
    expect(await ResolveMovedNavItem('Data Explorer', 'Dashboards', [dataExplorerWithDashboards(), DASHBOARDS])).toBeNull();
    expect(await ResolveMovedNavItem('Data Explorer', 'Dashboards', [DASHBOARDS])).toBeNull();
    expect(await ResolveMovedNavItem('Data Explorer', 'Dashboards', [DATA_EXPLORER])).toBeNull();
  });

  it('resolves FromApplicationRetired moves even when the retired app is excluded from active apps', async () => {
    const aiApp = application('7ACD423E-F36B-1410-8DAC-00021F8B792E', 'AI', [
      navItem('Operate', 'AIOperateResource', true),
      navItem('Govern', 'AIGovernanceResource'),
      navItem('Infra', 'AIInfraResource'),
      navItem('Build', 'AIBuildResource'),
      navItem('Observe', 'AIObserveResource'),
    ]);
    const adminApp = application('A0000000-0000-4000-8000-0000000000AD', 'Admin', [
      navItem('Identity & Access', 'AdminIdentityAccess', true),
    ]);

    const feedbackMove = await ResolveMovedNavItem('Agent Feedback', 'All Feedback', [aiApp]);
    expect(feedbackMove?.App).toBe(aiApp);
    expect(feedbackMove?.Move.ToNavItem).toBe('Observe');
    expect(feedbackMove?.Move.ToQueryParams).toEqual({ section: 'feedback' });

    const permMove = await ResolveMovedNavItem('Permissions', 'Audit Log', [adminApp]);
    expect(permMove?.App).toBe(adminApp);
    expect(permMove?.Move.ToNavItem).toBe('Identity & Access');
    expect(permMove?.Move.ToQueryParams).toEqual({ section: 'permission-audit' });

    const retiredRoot = ResolveRetiredApplication('realtime-recordings', [
      application('45869FB3-9BB8-475A-803B-E9F4510CF150', 'Notetaker', [navItem('Studio', 'NotetakerStudioResource', true), navItem('Recordings', 'RealtimeRecordingsDashboard')]),
    ]);
    expect(retiredRoot?.App.Name).toBe('Notetaker');
    expect(retiredRoot?.Move.ToNavItem).toBe('Recordings');
  });

  it('redirects consolidated Admin nav items (Data & Schema, Monitoring, Developer Tools, Execution Limits, Metadata Overrides)', async () => {
    const adminApp = application('DBCB423E-F36B-1410-8DAC-00021F8B792E', 'Admin', [
      navItem('Overview', 'AdminOverviewResource', true),
      navItem('Analytics & Audit', 'AdminAnalyticsAudit'),
      navItem('Identity & Access', 'AdminIdentityAccess'),
      navItem('System & Dev', 'AdminSystemDev'),
    ]);
    const dataExplorerApp = application('867CB743-50F2-4239-AEE1-97F147C77B8F', 'Data Explorer', [
      navItem('Data', 'DataExplorerResource', true),
      navItem('ERD', 'EntityAdmin'),
    ]);

    const erdMove = await ResolveMovedNavItem('Admin', 'Data & Schema', [adminApp, dataExplorerApp]);
    expect(erdMove?.App).toBe(dataExplorerApp);
    expect(erdMove?.Move.ToNavItem).toBe('ERD');

    const monMove = await ResolveMovedNavItem('Admin', 'Monitoring', [adminApp]);
    expect(monMove?.App).toBe(adminApp);
    expect(monMove?.Move.ToNavItem).toBe('System & Dev');
    expect(monMove?.Move.ToQueryParams).toEqual({ section: 'observatory' });

    const devMove = await ResolveMovedNavItem('Admin', 'Developer Tools', [adminApp]);
    expect(devMove?.App).toBe(adminApp);
    expect(devMove?.Move.ToNavItem).toBe('System & Dev');
    expect(devMove?.Move.ToQueryParams).toEqual({ section: 'graphql' });

    const limitsMove = await ResolveMovedNavItem('Admin', 'Execution Limits', [adminApp]);
    expect(limitsMove?.App).toBe(adminApp);
    expect(limitsMove?.Move.ToNavItem).toBe('System & Dev');
    expect(limitsMove?.Move.ToQueryParams).toEqual({ section: 'execution-limits' });

    const overridesMove = await ResolveMovedNavItem('Admin', 'Metadata Overrides', [adminApp]);
    expect(overridesMove?.App).toBe(adminApp);
    expect(overridesMove?.Move.ToNavItem).toBe('System & Dev');
    expect(overridesMove?.Move.ToQueryParams).toEqual({ section: 'metadata-overrides' });
  });
});

describe('NavigationService.SwitchToApp for a moved nav item', () => {
  it("retargets a saved tab and merges ToQueryParams for retired-app entries while keeping user params", async () => {
    const adminApp = application('A0000000-0000-4000-8000-0000000000AD', 'Admin', [
      navItem('Identity & Access', 'AdminIdentityAccess', true),
    ]);
    const { service, manager } = createService([adminApp]);
    loadWorkspace(manager, [
      {
        id: 'tab-cred-audit',
        applicationId: '1AC60B62-2CA1-4656-91C5-FDA8B155F17C',
        title: 'Audit Log',
        isPinned: false,
        configuration: {
          appName: 'Credentials',
          navItemName: 'Audit Log',
          driverClass: 'CredentialsAuditResource',
          queryParams: { range: '7d' },
        },
      },
    ]);

    expect(await service.RetargetMovedNavItemTabs()).toBe(1);
    const updated = manager.GetTab('tab-cred-audit');
    expect(updated?.applicationId).toBe(adminApp.ID);
    expect(updated?.configuration['navItemName']).toBe('Identity & Access');
    expect(updated?.configuration['queryParams']).toEqual({ section: 'credentials-audit', range: '7d' });
  });

  it("opens the Dashboards app's Library with the same query params when Data Explorer has no Dashboards nav item", async () => {
    const { service, manager, setActiveApp } = createService([DATA_EXPLORER, DASHBOARDS]);

    await service.SwitchToApp(DATA_EXPLORER.ID, 'Dashboards', { lib: 'favorites' });

    // Data Explorer is never the active app on the way.
    expect(setActiveApp.mock.calls).toEqual([[DASHBOARDS.ID]]);
    const tab = activeTab(manager);
    expect(tab?.applicationId).toBe(DASHBOARDS.ID);
    expect(tab?.configuration['navItemName']).toBe('Library');
    expect(tab?.configuration['queryParams']).toEqual({ lib: 'favorites' });
  });

  it("retargets Chat's legacy Tasks nav item to Agent Activity while preserving query params", async () => {
    const { service, manager, setActiveApp } = createService([CHAT]);

    await service.SwitchToApp(CHAT.ID, 'Tasks', { taskId: 'task-42' });

    expect(setActiveApp.mock.calls).toEqual([[CHAT.ID]]);
    const tab = activeTab(manager);
    expect(tab?.applicationId).toBe(CHAT.ID);
    expect(tab?.configuration['navItemName']).toBe('Agent Activity');
    expect(tab?.configuration['queryParams']).toEqual({ taskId: 'task-42' });
  });

  it("retargets Chat's legacy Collections nav item to Library while preserving query params", async () => {
    const { service, manager, setActiveApp } = createService([CHAT_LIBRARY]);

    await service.SwitchToApp(CHAT_LIBRARY.ID, 'Collections', { collectionId: 'col-9' });

    expect(setActiveApp.mock.calls).toEqual([[CHAT_LIBRARY.ID]]);
    const tab = activeTab(manager);
    expect(tab?.applicationId).toBe(CHAT_LIBRARY.ID);
    expect(tab?.configuration['navItemName']).toBe('Library');
    expect(tab?.configuration['queryParams']).toEqual({ collectionId: 'col-9' });
  });

  it('stays on Data Explorer when the user has no Dashboards app', async () => {
    const { service, manager, setActiveApp } = createService([DATA_EXPLORER]);

    await service.SwitchToApp(DATA_EXPLORER.ID, 'Dashboards', { lib: 'favorites' });

    expect(setActiveApp.mock.calls).toEqual([[DATA_EXPLORER.ID]]);
    const tab = activeTab(manager);
    expect(tab?.applicationId).toBe(DATA_EXPLORER.ID);
    expect(tab?.configuration['navItemName']).toBe('Data');
  });

  it('opens the Dashboards nav item of a Data Explorer that still has one', async () => {
    const dataExplorer = dataExplorerWithDashboards();
    const { service, manager, setActiveApp } = createService([dataExplorer, DASHBOARDS]);

    await service.SwitchToApp(dataExplorer.ID, 'Dashboards');

    expect(setActiveApp.mock.calls).toEqual([[dataExplorer.ID]]);
    const tab = activeTab(manager);
    expect(tab?.applicationId).toBe(dataExplorer.ID);
    expect(tab?.configuration['navItemName']).toBe('Dashboards');
  });
});

describe('NavigationService.RetargetMovedNavItemTabs', () => {
  it("makes a saved Data Explorer Dashboards tab a tab of the Dashboards app's Library, and leaves other tabs alone", async () => {
    const { service, manager } = createService([DATA_EXPLORER, DASHBOARDS]);
    const dataTab = savedDataTab();
    loadWorkspace(manager, [savedDashboardsTab(), dataTab]);

    expect(await service.RetargetMovedNavItemTabs()).toBe(1);

    expect(manager.GetTab('tab-dashboards')).toEqual({
      ...savedDashboardsTab(),
      applicationId: DASHBOARDS.ID,
      title: 'Library',
      configuration: {
        resourceType: 'Custom',
        driverClass: 'DashboardBrowserResource',
        appName: 'Dashboards',
        appId: DASHBOARDS.ID,
        navItemName: 'Library',
        queryParams: { lib: 'favorites' },
      },
    });
    expect(manager.GetActiveTabId()).toBe('tab-dashboards');
    expect(manager.GetTab('tab-data')).toBe(dataTab);
  });

  it('leaves the saved tab alone when the user has no Dashboards app', async () => {
    const { service, manager } = createService([DATA_EXPLORER]);
    const tabs = [savedDashboardsTab(), savedDataTab()];
    loadWorkspace(manager, tabs);
    const update = vi.spyOn(manager, 'UpdateConfiguration');

    expect(await service.RetargetMovedNavItemTabs()).toBe(0);

    expect(update).not.toHaveBeenCalled();
    expect(manager.GetConfiguration()?.tabs).toEqual(tabs);
  });

  it("decides once the user's app list has loaded", async () => {
    const apps: BaseApplication[] = [];
    let markReady: () => void = () => undefined;
    const ready = new Promise<void>((resolve) => (markReady = resolve));
    const { service, manager } = createService(apps, ready);
    loadWorkspace(manager, [savedDashboardsTab()]);

    const moving = service.RetargetMovedNavItemTabs();
    apps.push(DATA_EXPLORER, DASHBOARDS);
    markReady();

    expect(await moving).toBe(1);
    expect(manager.GetTab('tab-dashboards')?.applicationId).toBe(DASHBOARDS.ID);
  });

  it('keeps a tab that changed to another nav item while the move was looked up', async () => {
    const dataExplorer = application(DATA_EXPLORER.ID, 'Data Explorer', DATA_EXPLORER_NAV_ITEMS);
    const { service, manager } = createService([dataExplorer, DASHBOARDS]);
    loadWorkspace(manager, [savedDashboardsTab()]);
    const navItems = await dataExplorer.GetNavItems();
    vi.spyOn(dataExplorer, 'GetNavItems').mockImplementation(async () => {
      manager.UpdateTabConfiguration('tab-dashboards', { navItemName: 'Data', driverClass: 'DataExplorerResource' });
      return navItems;
    });

    expect(await service.RetargetMovedNavItemTabs()).toBe(0);

    const tab = manager.GetTab('tab-dashboards');
    expect(tab?.applicationId).toBe(DATA_EXPLORER.ID);
    expect(tab?.configuration['navItemName']).toBe('Data');
  });

  it("closes the saved tab when the Dashboards app already has a Library tab, which becomes active if the saved tab was", async () => {
    const { service, manager } = createService([DATA_EXPLORER, DASHBOARDS]);
    const library = libraryTab();
    loadWorkspace(manager, [savedDashboardsTab(), library]);

    expect(await service.RetargetMovedNavItemTabs()).toBe(1);

    expect(manager.GetConfiguration()?.tabs).toEqual([library]);
    expect(manager.GetActiveTabId()).toBe(library.id);
  });

  it('closes the saved tab when the Dashboards app already has a Library tab, and keeps the active tab when the saved tab was not active', async () => {
    const { service, manager } = createService([DATA_EXPLORER, DASHBOARDS]);
    const dataTab = savedDataTab();
    const library = libraryTab();
    loadWorkspace(manager, [dataTab, savedDashboardsTab(), library]);

    expect(await service.RetargetMovedNavItemTabs()).toBe(1);

    expect(manager.GetConfiguration()?.tabs).toEqual([dataTab, library]);
    expect(manager.GetActiveTabId()).toBe(dataTab.id);
  });

  it('logs a failure, returns 0 and writes nothing', async () => {
    const dataExplorer = application(DATA_EXPLORER.ID, 'Data Explorer', DATA_EXPLORER_NAV_ITEMS);
    const { service, manager } = createService([dataExplorer, DASHBOARDS]);
    const tabs = [savedDashboardsTab()];
    loadWorkspace(manager, tabs);
    vi.spyOn(dataExplorer, 'GetNavItems').mockRejectedValue(new Error('nav items unavailable'));
    const update = vi.spyOn(manager, 'UpdateConfiguration');
    vi.mocked(LogError).mockClear();

    expect(await service.RetargetMovedNavItemTabs()).toBe(0);

    expect(LogError).toHaveBeenCalledWith('NavigationService.RetargetMovedNavItemTabs: nav items unavailable');
    expect(update).not.toHaveBeenCalled();
    expect(manager.GetConfiguration()?.tabs).toEqual(tabs);
  });

  it('never runs twice at once, and the calls made during a run share the one run after it', async () => {
    const dataExplorer = application(DATA_EXPLORER.ID, 'Data Explorer', DATA_EXPLORER_NAV_ITEMS);
    const { service, manager } = createService([dataExplorer, DASHBOARDS]);
    loadWorkspace(manager, [savedDashboardsTab()]);
    const navItems = await dataExplorer.GetNavItems();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const getNavItems = vi.spyOn(dataExplorer, 'GetNavItems').mockImplementation(async () => {
      await held;
      return navItems;
    });

    const first = service.RetargetMovedNavItemTabs();
    const second = service.RetargetMovedNavItemTabs();
    const third = service.RetargetMovedNavItemTabs();
    await vi.waitFor(() => expect(getNavItems).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(getNavItems).toHaveBeenCalledTimes(1);
    expect(third).toBe(second);
    release();
    expect(await first).toBe(1);
    expect(await second).toBe(0);
    expect(getNavItems).toHaveBeenCalledTimes(1);
  });
});

describe('NavigationService.WatchMovedNavItemTabs', () => {
  it('moves a saved Data Explorer Dashboards tab when the Dashboards app is added after the workspace loaded', async () => {
    const apps = [DATA_EXPLORER];
    const { service, manager, applications$ } = createService(apps);
    loadWorkspace(manager, [savedDashboardsTab()]);
    const watch = await service.WatchMovedNavItemTabs();
    expect(manager.GetTab('tab-dashboards')?.applicationId).toBe(DATA_EXPLORER.ID);

    apps.push(DASHBOARDS);
    applications$.next([...apps]);

    await vi.waitFor(() => expect(manager.GetTab('tab-dashboards')?.applicationId).toBe(DASHBOARDS.ID));
    expect(manager.GetTab('tab-dashboards')?.configuration['navItemName']).toBe('Library');
    watch.unsubscribe();
  });

  it('runs again only when the app list changed and no app load is in progress', async () => {
    const apps = [DATA_EXPLORER];
    const { service, manager, applications$, loading$ } = createService(apps);
    loadWorkspace(manager, [savedDashboardsTab()]);
    const watch = await service.WatchMovedNavItemTabs();
    const retarget = vi.spyOn(service, 'RetargetMovedNavItemTabs');

    applications$.next([...apps]);
    loading$.next(true);
    apps.push(DASHBOARDS);
    applications$.next([...apps]);
    expect(retarget).not.toHaveBeenCalled();

    loading$.next(false);
    expect(retarget).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(manager.GetTab('tab-dashboards')?.applicationId).toBe(DASHBOARDS.ID));
    watch.unsubscribe();
  });
});

describe('Admin redesign moved nav items and retargetTab resource updates', () => {
  const ADMIN_ID = '11111111-1111-1111-1111-111111111111';
  const ERD_DASHBOARD_ID = 'F4C9433E-F36B-1410-8DAB-00021F8B792E';

  const ADMIN_APP = application(ADMIN_ID, 'Admin', [
    { Label: 'Overview', Icon: 'fa-solid fa-gauge', ResourceType: 'Custom', DriverClass: 'AdminOverviewResource', isDefault: true },
    { Label: 'System & Dev', Icon: 'fa-solid fa-heart-pulse', ResourceType: 'Custom', DriverClass: 'AdminSystemDev' },
  ]);

  const DATA_EXPLORER_WITH_ERD = application(DATA_EXPLORER.ID, 'Data Explorer', [
    ...DATA_EXPLORER_NAV_ITEMS,
    { Label: 'Queries', Icon: 'fa-solid fa-code', ResourceType: 'Custom', DriverClass: 'QueryBrowserResource' },
    { Label: 'ERD', Icon: 'fa-solid fa-diagram-project', ResourceType: 'Dashboards', RecordID: ERD_DASHBOARD_ID },
  ]);

  it('retargets a saved Admin Monitoring tab and updates its driverClass to AdminSystemDev', async () => {
    const { service, manager } = createService([ADMIN_APP, DATA_EXPLORER_WITH_ERD]);
    loadWorkspace(manager, [{
      id: 'tab-monitoring',
      applicationId: ADMIN_ID,
      title: 'Monitoring',
      resourceTypeId: '',
      resourceRecordId: '',
      isPinned: false,
      sequence: 0,
      configuration: {
        resourceType: 'Custom',
        driverClass: 'AdminMonitoring',
        appName: 'Admin',
        appId: ADMIN_ID,
        navItemName: 'Monitoring',
      },
    }]);

    expect(await service.RetargetMovedNavItemTabs()).toBe(1);

    const updated = manager.GetTab('tab-monitoring');
    expect(updated?.title).toBe('System & Dev');
    expect(updated?.configuration['resourceType']).toBe('Custom');
    expect(updated?.configuration['driverClass']).toBe('AdminSystemDev');
    expect(updated?.configuration['queryParams']).toEqual({ section: 'observatory' });
  });

  it('retargets a saved Admin Data & Schema tab to Data Explorer ERD and updates resourceType, recordId, and removes stale driverClass', async () => {
    const { service, manager } = createService([ADMIN_APP, DATA_EXPLORER_WITH_ERD]);
    loadWorkspace(manager, [{
      id: 'tab-data-schema',
      applicationId: ADMIN_ID,
      title: 'Data & Schema',
      resourceTypeId: '',
      resourceRecordId: '',
      isPinned: false,
      sequence: 0,
      configuration: {
        resourceType: 'Custom',
        driverClass: 'AdminDataSchema',
        appName: 'Admin',
        appId: ADMIN_ID,
        navItemName: 'Data & Schema',
      },
    }]);

    expect(await service.RetargetMovedNavItemTabs()).toBe(1);

    const updated = manager.GetTab('tab-data-schema');
    expect(updated?.applicationId).toBe(DATA_EXPLORER.ID);
    expect(updated?.title).toBe('ERD');
    expect(updated?.configuration['resourceType']).toBe('Dashboards');
    expect(updated?.resourceRecordId).toBe(ERD_DASHBOARD_ID);
    expect(updated?.configuration['driverClass']).toBeUndefined();
  });

  it('routes old Data & Schema links for database-designer, queries, and query-browser to their respective destinations instead of ERD', async () => {
    const dbDesigner = await ResolveMovedNavItem('Admin', 'Data & Schema', [ADMIN_APP, DATA_EXPLORER_WITH_ERD], MOVED_NAV_ITEMS, 'database-designer');
    expect(dbDesigner?.Move.ToApplication).toBe('Admin');
    expect(dbDesigner?.Move.ToNavItem).toBe('System & Dev');
    expect(dbDesigner?.Move.ToQueryParams).toEqual({ section: 'database-designer' });

    const queries = await ResolveMovedNavItem('Admin', 'Data & Schema', [ADMIN_APP, DATA_EXPLORER_WITH_ERD], MOVED_NAV_ITEMS, 'queries');
    expect(queries?.Move.ToApplication).toBe('Data Explorer');
    expect(queries?.Move.ToNavItem).toBe('Queries');

    const queryBrowser = await ResolveMovedNavItem('Admin', 'Data & Schema', [ADMIN_APP, DATA_EXPLORER_WITH_ERD], MOVED_NAV_ITEMS, 'query-browser');
    expect(queryBrowser?.Move.ToApplication).toBe('Data Explorer');
    expect(queryBrowser?.Move.ToNavItem).toBe('Queries');
  });

  it('drops a saved legacy tab instead of keeping its old driverClass when the user lacks access to the moved destination', async () => {
    // Admin app where System & Dev is hidden from this user (filtered out by GetNavItems).
    const adminWithoutSystemDev = application(ADMIN_ID, 'Admin', [
      { Label: 'Overview', Icon: 'fa-solid fa-gauge', ResourceType: 'Custom', DriverClass: 'AdminOverviewResource', isDefault: true },
    ]);
    const { service, manager } = createService([adminWithoutSystemDev]);
    loadWorkspace(manager, [{
      id: 'tab-monitoring',
      applicationId: ADMIN_ID,
      title: 'Monitoring',
      resourceTypeId: '',
      resourceRecordId: '',
      isPinned: false,
      sequence: 0,
      configuration: {
        resourceType: 'Custom',
        driverClass: 'AdminMonitoring',
        appName: 'Admin',
        appId: ADMIN_ID,
        navItemName: 'Monitoring',
      },
    }]);

    expect(await service.RetargetMovedNavItemTabs()).toBe(1);
    expect(manager.GetTab('tab-monitoring')).toBeUndefined();
    expect(manager.GetConfiguration()?.tabs).toEqual([]);
  });

  it('does not open a moved nav item via SwitchToApp when the destination nav item is hidden from the user', async () => {
    const adminWithoutSystemDev = application(ADMIN_ID, 'Admin', [
      { Label: 'Overview', Icon: 'fa-solid fa-gauge', ResourceType: 'Custom', DriverClass: 'AdminOverviewResource', isDefault: true },
    ]);
    const { service, manager, setActiveApp } = createService([adminWithoutSystemDev]);

    await service.SwitchToApp(ADMIN_ID, 'Monitoring');

    expect(setActiveApp).not.toHaveBeenCalled();
    expect(manager.GetConfiguration()?.tabs).toEqual([]);
  });

  it('redirects legacy Integrations Connector analytics nav item to Activity with view=telemetry', async () => {
    const integrationsApp = application('76207764-B53D-4847-B3A9-498D9C12947E', 'Integrations', [
      navItem('Overview', 'IntegrationOverviewDashboard', true),
      navItem('Integrations', 'IntegrationConnections'),
      navItem('Activity', 'IntegrationActivity'),
      navItem('Schedules', 'IntegrationSchedules'),
    ]);

    const found = FindMovedNavItem('Integrations', 'Connector analytics');
    expect(found).toEqual({
      FromApplication: 'Integrations',
      FromNavItem: 'Connector analytics',
      ToApplication: 'Integrations',
      ToNavItem: 'Activity',
      ToQueryParams: { view: 'telemetry' },
    });

    const resolved = await ResolveMovedNavItem('Integrations', 'Connector analytics', [integrationsApp]);
    expect(resolved?.App).toBe(integrationsApp);
    expect(resolved?.Move.ToNavItem).toBe('Activity');
    expect(resolved?.Move.ToQueryParams).toEqual({ view: 'telemetry' });
  });

  it('redirects all 9 legacy AI App nav items to the 5-group AI v2 workspace with section query params', async () => {
    const aiAppV2 = application('7ACD423E-F36B-1410-8DAC-00021F8B792E', 'AI', [
      navItem('Operate', 'AIOperateResource', true),
      navItem('Govern', 'AIGovernanceResource'),
      navItem('Infra', 'AIInfraResource'),
      navItem('Build', 'AIBuildResource'),
      navItem('Observe', 'AIObserveResource'),
    ]);

    const expectedMoves: Array<[string, string, string]> = [
      ['Overview', 'Operate', 'overview'],
      ['Agent Requests', 'Operate', 'agent-requests'],
      ['Agents', 'Build', 'agents'],
      ['Prompts', 'Build', 'prompts'],
      ['MCP', 'Build', 'mcp'],
      ['Models', 'Infra', 'models'],
      ['Configuration', 'Infra', 'configurations'],
      ['Analytics', 'Observe', 'executive-summary'],
      ['Feedback', 'Observe', 'feedback'],
    ];

    for (const [legacyLabel, targetGroup, targetSection] of expectedMoves) {
      const resolved = await ResolveMovedNavItem('AI', legacyLabel, [aiAppV2]);
      expect(resolved?.App).toBe(aiAppV2);
      expect(resolved?.Move.ToNavItem).toBe(targetGroup);
      expect(resolved?.Move.ToQueryParams).toEqual({ section: targetSection });
    }
  });
});
