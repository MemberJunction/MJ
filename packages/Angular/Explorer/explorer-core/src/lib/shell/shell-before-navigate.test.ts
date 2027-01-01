import '@angular/compiler';
import { describe, it, expect, vi } from 'vitest';
import { Subject } from 'rxjs';
import { WorkspaceStateManager, CreateDefaultWorkspaceConfiguration, NOTETAKER_APPLICATION_ID, MEET_APPLICATION_ID } from '@memberjunction/ng-base-application';
import type { NavItem } from '@memberjunction/ng-base-application';
import { NavigationService, type BeforeNavigateEvent } from '@memberjunction/ng-shared';
import type { AppShellContext } from './app-shell-region';
import type { ShellChromeFlags } from './shell-chrome-policy';
import { ShellComponent } from './shell.component';

const NAV_ITEM: NavItem = { Label: 'Overview', ResourceType: 'Custom', DriverClass: 'OverviewResource', isDefault: true };
const SECOND_NAV_ITEM: NavItem = { Label: 'Reports', ResourceType: 'Custom', DriverClass: 'ReportsResource', isDefault: false };

interface MockShellApp {
  ID: string;
  Name: string;
  GetColor: () => string;
  GetNavItems: () => Promise<NavItem[]>;
  CreateDefaultTab: () => Promise<{ ApplicationId: string; Title: string; Configuration: Record<string, unknown>; IsPinned: boolean }>;
}

function createApp(id: string, name: string, navItems: NavItem[] = [NAV_ITEM]): MockShellApp {
  return {
    ID: id,
    Name: name,
    GetColor: () => 'var(--mj-brand-primary)',
    GetNavItems: async () => navItems,
    CreateDefaultTab: async () => ({
      ApplicationId: id,
      Title: navItems[0]?.Label ?? name,
      Configuration: {
        resourceType: 'Custom',
        driverClass: navItems[0]?.DriverClass ?? 'DefaultResource',
        navItemName: navItems[0]?.Label ?? name,
      },
      IsPinned: false,
    }),
  };
}

function createNavigationService(apps: MockShellApp[] = [createApp('app-1', 'Portal')]): {
  nav: NavigationService;
  manager: WorkspaceStateManager;
  setActiveAppSpy: ReturnType<typeof vi.fn>;
  appManager: {
    GetAppById: (id: string) => MockShellApp | undefined;
    GetAppByName: (name: string) => MockShellApp | undefined;
    GetAllApps: () => MockShellApp[];
    GetAllSystemApps: () => MockShellApp[];
    GetActiveApp: () => MockShellApp;
    SetActiveApp: ReturnType<typeof vi.fn>;
  };
} {
  const manager = new WorkspaceStateManager();
  manager.UpdateConfiguration(CreateDefaultWorkspaceConfiguration());
  let activeApp = apps[0];
  const setActiveAppSpy = vi.fn(async (id: string) => {
    const match = apps.find((a) => a.ID === id);
    if (match) {
      activeApp = match;
    }
  });
  const appManager = {
    GetAppById: (id: string) => apps.find((a) => a.ID === id),
    GetAppByName: (name: string) => apps.find((a) => a.Name === name),
    GetAllApps: () => apps,
    GetAllSystemApps: () => apps,
    GetActiveApp: () => activeApp,
    SetActiveApp: setActiveAppSpy,
  };
  const nav = Object.create(NavigationService.prototype) as NavigationService;
  Object.assign(nav, {
    dashboardEditModeRequests: new Subject<string>(),
    beforeNavigate$: new Subject<BeforeNavigateEvent>(),
    workspaceManager: manager,
    appManager,
    shiftKeyPressed: false,
    ShiftClickOpensNewTab: true,
  });
  return { nav, manager, setActiveAppSpy, appManager };
}

function createShell(
  nav: NavigationService,
  manager?: WorkspaceStateManager,
  appManager?: ReturnType<typeof createNavigationService>['appManager'],
  shiftClickOpensNewTab = true
): ShellComponent {
  const shell = Object.create(ShellComponent.prototype) as ShellComponent;
  Object.assign(shell, {
    navigationService: nav,
    workspaceManager: manager,
    appManager,
    authBase: { GetSessionScope: () => null },
    ActiveApp: appManager?.GetActiveApp() ?? createApp('app-1', 'Portal'),
    Loading: false,
    IsViewingSystemTab: true,
    CloseMobileNav: vi.fn(),
    CloseNotificationsPopover: vi.fn(),
    ToggleSearch: vi.fn(),
    showNotifications: vi.fn(),
    refreshMenuElements: vi.fn(),
    buildResourceUrl: vi.fn(async () => '/app/portal/overview'),
    router: { navigateByUrl: vi.fn(async () => true) },
    cdr: { detectChanges: vi.fn(), markForCheck: vi.fn() },
    userMenu: {
      GetMenuItems: () => [{ id: 'profile', adminOnly: false, developerOnly: false }],
      HandleItemClick: vi.fn(async () => ({ success: true, closeMenu: true })),
    },
    _chromeFlags: {
      searchBar: true,
      searchPreview: true,
      notifications: true,
      appSwitcher: true,
      appSwitcherStyle: 'auto',
      navBarApps: true,
      appNav: true,
      chatOverlay: true,
      activity: true,
      mobileNavActions: true,
      tabStrip: true,
      appConfigure: true,
      shiftClickOpensNewTab,
      recordOpenStyle: 'records',
    } satisfies ShellChromeFlags,
  });
  Object.defineProperty(shell, 'ShowAdminMenuItems', { get: () => true, configurable: true });
  return shell;
}

describe('ShellComponent — BeforeNavigate guard wiring', () => {
  it('fires BeforeNavigate$ exactly once on OnNavItemClick and blocks tab creation when canceled', () => {
    const { nav, manager } = createNavigationService();
    const events: BeforeNavigateEvent[] = [];
    nav.BeforeNavigate$.subscribe((event) => {
      events.push(event);
      event.Cancel = true;
    });

    const shell = createShell(nav);
    shell.OnNavItemClick({ item: NAV_ITEM, shiftKey: false });

    expect(events).toHaveLength(1);
    expect(events[0].Target.Kind).toBe('nav-item');
    expect(events[0].Target.NavItemName).toBe('Overview');
    expect(manager.GetConfiguration()?.tabs).toHaveLength(0);
  });

  it('blocks user menu click actions when BeforeNavigate$ cancels user-menu', async () => {
    const { nav } = createNavigationService();
    const events: BeforeNavigateEvent[] = [];
    nav.BeforeNavigate$.subscribe((event) => {
      events.push(event);
      event.Cancel = true;
    });

    const shell = createShell(nav);
    await shell.OnUserMenuItemClick('profile');

    const userMenu = Reflect.get(shell, 'userMenu') as { HandleItemClick: ReturnType<typeof vi.fn> };
    expect(events).toHaveLength(1);
    expect(events[0].Target.Kind).toBe('user-menu');
    expect(events[0].Target.Label).toBe('profile');
    expect(userMenu.HandleItemClick).not.toHaveBeenCalled();
  });

  it('blocks mobile nav Search and Notifications actions when canceled', () => {
    const { nav } = createNavigationService();
    const events: BeforeNavigateEvent[] = [];
    nav.BeforeNavigate$.subscribe((event) => {
      events.push(event);
      event.Cancel = true;
    });

    const shell = createShell(nav);
    shell.OnMobileNavSearchClick();
    shell.OnMobileNavNotificationsClick();

    expect(events.map((e) => `${e.Target.Kind}:${e.Target.Label}`)).toEqual([
      'mobile-nav:search',
      'mobile-nav:notifications',
    ]);
    expect(shell.ToggleSearch).not.toHaveBeenCalled();
    expect(shell.showNotifications).not.toHaveBeenCalled();
    expect(shell.CloseMobileNav).not.toHaveBeenCalled();
  });

  it('runs mobile nav Search and Notifications actions when not canceled', () => {
    const { nav } = createNavigationService();
    const shell = createShell(nav);

    shell.OnMobileNavSearchClick();
    shell.OnMobileNavNotificationsClick();

    expect(shell.ToggleSearch).toHaveBeenCalledTimes(1);
    expect(shell.showNotifications).toHaveBeenCalledTimes(1);
    expect(shell.CloseMobileNav).toHaveBeenCalledTimes(2);
  });

  it('guards OnAppSwitch before SetActiveApp and emits BeforeNavigate$ once across all branches', async () => {
    const app1 = createApp('app-1', 'Portal');
    const app2 = createApp('app-2', 'Analytics');
    const { nav, manager, setActiveAppSpy, appManager } = createNavigationService([app1, app2]);
    const shell = createShell(nav, manager, appManager);
    const events: BeforeNavigateEvent[] = [];
    const sub = nav.BeforeNavigate$.subscribe((e) => {
      events.push(e);
      e.Cancel = true;
    });

    // 1. Canceled — must not mutate SetActiveApp, IsViewingSystemTab, or tabs
    await shell.OnAppSwitch('app-2');
    expect(events).toHaveLength(1);
    expect(setActiveAppSpy).not.toHaveBeenCalled();
    expect(shell.IsViewingSystemTab).toBe(true);
    expect(manager.GetConfiguration()?.tabs).toHaveLength(0);

    // 2. Default tab creation (appTabs.length === 0)
    sub.unsubscribe();
    events.length = 0;
    nav.BeforeNavigate$.subscribe((e) => events.push(e));
    await shell.OnAppSwitch('app-2');
    expect(events).toHaveLength(1);
    expect(setActiveAppSpy).toHaveBeenCalledWith('app-2');
    expect(manager.GetAppTabs('app-2')).toHaveLength(1);

    // 3. Existing tab activation
    events.length = 0;
    const existingTabId = manager.GetAppTabs('app-2')[0].id;
    const setActiveTabSpy = vi.spyOn(manager, 'SetActiveTab');
    await shell.OnAppSwitch('app-2');
    expect(events).toHaveLength(1);
    expect(setActiveTabSpy).toHaveBeenCalledWith(existingTabId);

    // 4. App has a non-default tab, so default nav item is opened via OpenNavItem(skipBeforeNavigate: true)
    const app3 = createApp('app-3', 'Ops', [NAV_ITEM, SECOND_NAV_ITEM]);
    const h3 = createNavigationService([app1, app3]);
    const shell3 = createShell(h3.nav, h3.manager, h3.appManager);
    h3.manager.OpenTab({
      ApplicationId: 'app-3',
      Title: 'Reports',
      Configuration: { resourceType: 'Custom', driverClass: 'ReportsResource', navItemName: 'Reports' },
      IsPinned: false,
    }, 'var(--mj-brand-primary)');
    const events3: BeforeNavigateEvent[] = [];
    h3.nav.BeforeNavigate$.subscribe((e) => events3.push(e));
    await shell3.OnAppSwitch('app-3');
    expect(events3).toHaveLength(1);
    expect(h3.manager.GetAppTabs('app-3').some((t) => t.title === 'Overview')).toBe(true);

    // 5. Shift-click on nav bar app button (openNavBarAppInNewTab)
    const h4 = createNavigationService([app1, app2]);
    const shell4 = createShell(h4.nav, h4.manager, h4.appManager, true);
    const events4: BeforeNavigateEvent[] = [];
    h4.nav.BeforeNavigate$.subscribe((e) => events4.push(e));
    const onNavBarAppClick = Reflect.get(shell4, 'OnNavBarAppClick') as (
      app: MockShellApp,
      event: Pick<MouseEvent, 'shiftKey'>
    ) => void;
    onNavBarAppClick.call(shell4, app2, { shiftKey: true });
    await Promise.resolve();
    expect(events4).toHaveLength(1);
    expect(events4[0].Target.AppId).toBe('app-2');
  });

  it('preserves explicit forceNewTab in region NavigateToNavItem when shiftClickOpensNewTab is false', () => {
    const app1 = createApp('app-1', 'Portal');
    const { nav, manager, appManager } = createNavigationService([app1]);
    nav.ShiftClickOpensNewTab = false;
    const shell = createShell(nav, manager, appManager, false);

    // Seed an existing tab so forceNewTab is observable via OpenTabForced vs OpenTab
    nav.OpenNavItem(app1.ID, NAV_ITEM, app1.GetColor());
    const openTabForcedSpy = vi.spyOn(manager, 'OpenTabForced');

    const buildRegionContext = Reflect.get(shell, 'buildRegionContext') as (app: MockShellApp) => AppShellContext;
    const ctx = buildRegionContext.call(shell, app1);
    ctx.NavigateToNavItem(SECOND_NAV_ITEM, true);

    expect(openTabForcedSpy).toHaveBeenCalledTimes(1);
    expect(manager.GetConfiguration()?.tabs).toHaveLength(2);

    // Real DOM shift-click event still respects shiftClickOpensNewTab === false
    openTabForcedSpy.mockClear();
    shell.OnNavItemClick({ item: SECOND_NAV_ITEM, shiftKey: true });
    expect(openTabForcedSpy).not.toHaveBeenCalled();
  });

  it('guards desktop notification bell click and region OpenNotifications', () => {
    const app1 = createApp('app-1', 'Portal');
    const { nav, manager, appManager } = createNavigationService([app1]);
    const shell = createShell(nav, manager, appManager);
    const events: BeforeNavigateEvent[] = [];
    nav.BeforeNavigate$.subscribe((e) => {
      events.push(e);
      e.Cancel = true;
    });

    shell.OnNotificationsBellClick();
    expect(shell.showNotifications).not.toHaveBeenCalled();

    const buildRegionContext = Reflect.get(shell, 'buildRegionContext') as (app: MockShellApp) => AppShellContext;
    const ctx = buildRegionContext.call(shell, app1);
    ctx.OpenNotifications();
    expect(shell.showNotifications).not.toHaveBeenCalled();
    expect(events.map((e) => `${e.Target.Kind}:${e.Target.Label}`)).toEqual([
      'user-menu:notifications',
      'user-menu:notifications',
    ]);
  });

  it('switches Inbox to channel=notifications with ReplaceQueryParams and ForceQueryParamDelivery when the header bell is clicked', async () => {
    const inboxApp = createApp('78B0C46C-2E66-4956-9FBF-71B204FEFB68', 'Inbox');
    const { nav, manager, appManager } = createNavigationService([inboxApp]);
    const switchToAppSpy = vi.spyOn(nav, 'SwitchToApp').mockResolvedValue(true);
    const adoptSpy = vi.fn().mockReturnValue(true);
    Object.assign(appManager, {
      GetAppByPath: (path: string) => (path === 'inbox' ? inboxApp : undefined),
      GetAppByName: (name: string) => (name === 'Inbox' ? inboxApp : undefined),
      AdoptSessionApplication: adoptSpy,
    });

    const shell = createShell(nav, manager, appManager);
    // Restore the real showNotifications method on this test harness instance
    shell.showNotifications = ShellComponent.prototype.showNotifications;

    shell.OnNotificationsBellClick();
    await Promise.resolve();

    expect(adoptSpy).toHaveBeenCalledWith('78B0C46C-2E66-4956-9FBF-71B204FEFB68');
    expect(switchToAppSpy).toHaveBeenCalledWith(
      '78B0C46C-2E66-4956-9FBF-71B204FEFB68',
      'Inbox',
      { channel: 'notifications' },
      { ReplaceQueryParams: true, ForceQueryParamDelivery: true },
    );
  });

  it('syncs NavigationService.ShiftClickOpensNewTab when invalidateChromeFlags clears cached flags', () => {
    const app1 = createApp('app-1', 'Portal');
    const { nav, manager, appManager } = createNavigationService([app1]);
    const shell = createShell(nav, manager, appManager, true);
    Object.assign(shell, {
      chromePolicy: {
        Resolve: (flags: ShellChromeFlags): ShellChromeFlags => ({
          ...flags,
          shiftClickOpensNewTab: false,
        }),
      },
    });
    expect(nav.ShiftClickOpensNewTab).toBe(true);

    const invalidate = Reflect.get(shell, 'invalidateChromeFlags') as () => void;
    invalidate.call(shell);
    expect(nav.ShiftClickOpensNewTab).toBe(false);
  });

  it('keeps a newer shell OnAppSwitch when an older chat OpenAppFromChat resolves afterward (R4 H1)', async () => {
    const inbox = createApp('app-1', 'Inbox');
    const data = createApp('app-2', 'Data Explorer');
    const { nav, manager, appManager } = createNavigationService([data, inbox]);
    const shell = createShell(nav, manager, appManager);

    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    inbox.GetNavItems = async () => {
      await gate;
      return [NAV_ITEM];
    };

    const pending = nav.OpenAppFromChat({
      AppNameOrID: 'Inbox',
      NavItemName: NAV_ITEM.Label,
    });

    await shell.OnAppSwitch(data.ID);
    release();

    expect(await pending).toBe(false);
    expect(appManager.GetActiveApp()).toBe(data);
  });

  it('aborts a suspended shell OnAppSwitch when a newer chat OpenAppFromChat completes first (R5 H1)', async () => {
    const inbox = createApp('app-1', 'Inbox');
    const data = createApp('app-2', 'Data Explorer');
    const { nav, manager, appManager } = createNavigationService([inbox, data]);
    const shell = createShell(nav, manager, appManager);

    let releaseDataNavItems!: () => void;
    const dataGate = new Promise<void>(resolve => { releaseDataNavItems = resolve; });
    data.GetNavItems = async () => {
      await dataGate;
      return [NAV_ITEM];
    };

    // Start shell switch to Data Explorer; it suspends in GetNavItems()
    const slowShellSwitch = shell.OnAppSwitch(data.ID);
    await Promise.resolve();
    await Promise.resolve();

    // Newer chat OpenAppFromChat navigates to Inbox and completes first
    expect(await nav.OpenAppFromChat({ AppNameOrID: 'Inbox', NavItemName: NAV_ITEM.Label })).toBe(true);
    const inboxTabId = manager.GetActiveTabId();
    expect(inboxTabId).toBeTruthy();

    // Resuming the stale shell switch must NOT create/activate a Data Explorer tab or overwrite URL
    const routerNavSpy = Reflect.get(shell, 'router') as { navigateByUrl: ReturnType<typeof vi.fn> };
    routerNavSpy.navigateByUrl.mockClear();
    releaseDataNavItems();
    await slowShellSwitch;

    expect(appManager.GetActiveApp()).toBe(inbox);
    expect(manager.GetActiveTabId()).toBe(inboxTabId);
    expect(manager.GetAppTabs(data.ID)).toHaveLength(0);
    expect(routerNavSpy.navigateByUrl).not.toHaveBeenCalled();
  });

  it('keeps LoadingAppId owned by the newer OnAppSwitch when two switches to the same app overlap (R6 L2)', async () => {
    const data = createApp('app-2', 'Data Explorer');
    const { nav, manager, appManager } = createNavigationService([data]);
    const shell = createShell(nav, manager, appManager);

    let releaseFirst!: () => void;
    let releaseSecond!: () => void;
    let callCount = 0;
    data.GetNavItems = () => new Promise<NavItem[]>(resolve => {
      callCount++;
      if (callCount === 1) {
        releaseFirst = () => resolve([NAV_ITEM]);
      } else {
        releaseSecond = () => resolve([NAV_ITEM]);
      }
    });

    const first = shell.OnAppSwitch(data.ID);
    await Promise.resolve();
    await Promise.resolve();
    const second = shell.OnAppSwitch(data.ID);
    await Promise.resolve();
    await Promise.resolve();

    expect(shell.LoadingAppId).toBe(data.ID);
    releaseFirst();
    await first;
    // Older switch's finally must NOT clear the newer switch's LoadingAppId
    expect(shell.LoadingAppId).toBe(data.ID);

    releaseSecond();
    await second;
    expect(shell.LoadingAppId).toBeNull();
  });

  it('shell recording/meet jumps, browser history sync, and overlapping null-default switches hold invariants (R7 H1/M3)', async () => {
    // 1. H1: OnJumpToNotetakerRecording supersedes a suspended OpenAppFromChat
    {
      const rec = createApp(NOTETAKER_APPLICATION_ID, 'Notetaker');
      const inbox = createApp('app-2', 'Inbox');
      const { nav, manager, appManager } = createNavigationService([rec, inbox]);
      const shell = createShell(nav, manager, appManager);

      const tab = nav.OpenNavItem(rec.ID, NAV_ITEM, rec.GetColor(), { pinTab: true });
      nav.OpenNavItem(rec.ID, SECOND_NAV_ITEM, rec.GetColor(), { forceNewTab: true });

      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      inbox.GetNavItems = async () => {
        await gate;
        return [NAV_ITEM];
      };

      const pending = nav.OpenAppFromChat({ AppNameOrID: 'Inbox', NavItemName: 'Overview' });
      await shell.OnJumpToNotetakerRecording();
      release();

      expect(await pending).toBe(false);
      expect(manager.GetActiveTabId()).toBe(tab);
    }

    // 2. H1: OnReturnToMeetCall supersedes a suspended OpenAppFromChat
    {
      const meet = createApp(MEET_APPLICATION_ID, 'Meet');
      const inbox = createApp('app-2', 'Inbox');
      const { nav, manager, appManager } = createNavigationService([meet, inbox]);
      const shell = createShell(nav, manager, appManager);

      const meetTab = nav.OpenNavItem(meet.ID, NAV_ITEM, meet.GetColor(), { pinTab: true });
      nav.OpenNavItem(meet.ID, SECOND_NAV_ITEM, meet.GetColor(), { forceNewTab: true });

      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      inbox.GetNavItems = async () => {
        await gate;
        return [NAV_ITEM];
      };

      const pending = nav.OpenAppFromChat({ AppNameOrID: 'Inbox', NavItemName: 'Overview' });
      await shell.OnReturnToMeetCall();
      release();

      expect(await pending).toBe(false);
      expect(manager.GetActiveTabId()).toBe(meetTab);
    }

    // 3. H1: syncWorkspaceWithUrl (browser back/forward to another tab) supersedes a suspended OpenAppFromChat
    {
      const portal = createApp('app-1', 'Portal');
      const inbox = createApp('app-2', 'Inbox');
      const { nav, manager, appManager } = createNavigationService([portal, inbox]);
      const shell = createShell(nav, manager, appManager);

      const tabA = nav.OpenNavItem(portal.ID, NAV_ITEM, portal.GetColor(), { pinTab: true });
      nav.OpenNavItem(portal.ID, SECOND_NAV_ITEM, portal.GetColor(), { forceNewTab: true });
      Object.assign(shell, {
        HasZeroApplicationGrants: false,
        findTabForUrl: vi.fn(async () => manager.GetTab(tabA)),
        extractQueryParamsFromUrl: vi.fn(() => ({})),
        queryParamsEqual: vi.fn(() => true),
      });

      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      inbox.GetNavItems = async () => {
        await gate;
        return [NAV_ITEM];
      };

      const pending = nav.OpenAppFromChat({ AppNameOrID: 'Inbox', NavItemName: 'Overview' });
      const syncWorkspaceWithUrl = Reflect.get(shell, 'syncWorkspaceWithUrl') as (url: string, navigatedAt?: number) => Promise<boolean>;
      await syncWorkspaceWithUrl.call(shell, '/app/portal/overview', Date.now() + 1000);
      release();

      expect(await pending).toBe(false);
      expect(manager.GetActiveTabId()).toBe(tabA);
    }

    // 4. M3: Two overlapping OnAppSwitch calls whose CreateDefaultTab() returns null keep Home active
    {
      const home = createApp('app-1', 'Home');
      const data = createApp('app-2', 'Data Explorer');
      const { nav, manager, appManager, setActiveAppSpy } = createNavigationService([home, data]);
      const shell = createShell(nav, manager, appManager);
      const resolvers: Array<() => void> = [];
      data.CreateDefaultTab = () => new Promise(resolve => {
        resolvers.push(() => resolve(null as unknown as Awaited<ReturnType<MockShellApp['CreateDefaultTab']>>));
      });

      const first = shell.OnAppSwitch(data.ID);
      const second = shell.OnAppSwitch(data.ID);
      await Promise.resolve();
      for (const r of resolvers) {
        r();
      }
      await Promise.all([first, second]);

      expect(appManager.GetActiveApp()).toBe(home);
      expect(setActiveAppSpy).not.toHaveBeenCalledWith(data.ID);
    }
  });

  it('browser Back to dashboard-only app or async findTabForUrl supersedes chat, and shortcuts skip closed tabs (R8 H1/M1)', async () => {
    // 1. H1a: Back to a dashboard-only app (no nav items, no existing tabs) supersedes suspended chat nav
    {
      const home = createApp('h', 'Home');
      const solo = createApp('s', 'Solo', []);
      const inbox = createApp('i', 'Inbox');
      const { nav, manager, appManager } = createNavigationService([home, solo, inbox]);
      const shell = createShell(nav, manager, appManager);
      Object.assign(appManager, {
        GetAppByPath: (p: string) => (p === 'solo' ? solo : undefined),
      });
      Object.assign(shell, { HasZeroApplicationGrants: false });
      nav.OpenNavItem(home.ID, NAV_ITEM, home.GetColor());

      let release!: () => void;
      const gate = new Promise<void>(r => { release = r; });
      inbox.GetNavItems = async () => {
        await gate;
        return [NAV_ITEM];
      };

      const pending = nav.OpenAppFromChat({ AppNameOrID: 'Inbox', NavItemName: 'Overview' });
      const syncWorkspaceWithUrl = Reflect.get(shell, 'syncWorkspaceWithUrl') as (url: string, navigatedAt?: number) => Promise<boolean>;
      await syncWorkspaceWithUrl.call(shell, '/app/solo', Date.now() + 1000);

      expect(manager.GetTab(manager.GetActiveTabId()!)?.applicationId).toBe(solo.ID);
      release();
      expect(await pending).toBe(false);
      expect(manager.GetTab(manager.GetActiveTabId()!)?.applicationId).toBe(solo.ID);
    }

    // 2. H1b: Async findTabForUrl cancels suspended chat nav BEFORE awaiting so chat cannot activate first
    {
      const portal = createApp('p', 'Portal');
      const inbox = createApp('i', 'Inbox');
      const { nav, manager, appManager } = createNavigationService([portal, inbox]);
      const shell = createShell(nav, manager, appManager);

      const tabA = nav.OpenNavItem(portal.ID, NAV_ITEM, portal.GetColor(), { pinTab: true });
      nav.OpenNavItem(portal.ID, SECOND_NAV_ITEM, portal.GetColor(), { forceNewTab: true });

      let releaseInbox!: () => void;
      const inboxGate = new Promise<void>(r => { releaseInbox = r; });
      inbox.GetNavItems = async () => {
        await inboxGate;
        return [NAV_ITEM];
      };
      let releaseFind!: () => void;
      const findGate = new Promise<void>(r => { releaseFind = r; });
      Object.assign(shell, {
        HasZeroApplicationGrants: false,
        findTabForUrl: vi.fn(async () => {
          await findGate;
          return manager.GetTab(tabA);
        }),
        extractQueryParamsFromUrl: vi.fn(() => ({})),
        queryParamsEqual: vi.fn(() => true),
      });

      const pending = nav.OpenAppFromChat({ AppNameOrID: 'Inbox', NavItemName: 'Overview' });
      // Allow OpenAppFromChat to enter inbox.GetNavItems() before browser Back starts
      await Promise.resolve();
      const syncWorkspaceWithUrl = Reflect.get(shell, 'syncWorkspaceWithUrl') as (url: string, navigatedAt?: number) => Promise<boolean>;
      const backPromise = syncWorkspaceWithUrl.call(shell, '/app/portal/overview', Date.now() + 1000);
      await Promise.resolve();

      // Release older chat navigation WHILE findTabForUrl is still suspended
      releaseInbox();
      expect(await pending).toBe(false);

      releaseFind();
      await backPromise;
      expect(manager.GetActiveTabId()).toBe(tabA);
    }

    // 3. M1: Shortcut activation skips selecting a tab that was closed during SetActiveApp
    {
      const rec = createApp(NOTETAKER_APPLICATION_ID, 'Notetaker');
      const home = createApp('h', 'Home');
      const { nav, manager, appManager } = createNavigationService([home, rec]);
      const shell = createShell(nav, manager, appManager);
      const keepTab = nav.OpenNavItem(home.ID, NAV_ITEM, home.GetColor(), { pinTab: true });
      const recTab = nav.OpenNavItem(rec.ID, SECOND_NAV_ITEM, rec.GetColor(), { forceNewTab: true });
      manager.SetActiveTab(keepTab);

      let releaseActivate!: () => void;
      let blockedOnce = false;
      const origSetActive = appManager.SetActiveApp as unknown as (id: string) => Promise<void>;
      appManager.SetActiveApp = vi.fn(async (id: string) => {
        if (!blockedOnce) {
          blockedOnce = true;
          await new Promise<void>(r => { releaseActivate = r; });
        }
        await origSetActive(id);
      });

      const jumpPromise = shell.OnJumpToNotetakerRecording();
      await Promise.resolve();
      // Close the captured Notetaker tab while SetActiveApp is suspended
      manager.CloseTab(recTab);
      releaseActivate();
      await jumpPromise;

      expect(manager.GetTab(manager.GetActiveTabId()!)).toBeDefined();
      expect(manager.GetActiveTabId()).toBe(keepTab);
      // M1 (R9): Closing the captured shortcut tab during activation restores Home as activeApp
      expect(appManager.GetActiveApp()).toBe(home);
    }

    // 4. H1a (R9): Stale named route /app/:app/:navItem cannot reclaim focus after newer OpenAppFromChat
    {
      const portal = createApp('p', 'Portal');
      const inbox = createApp('i', 'Inbox');
      const { nav, manager, appManager } = createNavigationService([portal, inbox]);
      const shell = createShell(nav, manager, appManager);
      Object.assign(appManager, { GetAppByPath: (path: string) => (path === 'portal' ? portal : undefined) });
      Object.assign(shell, { HasZeroApplicationGrants: false });

      let releasePortalNav!: () => void;
      portal.GetNavItems = () => new Promise<NavItem[]>(r => { releasePortalNav = () => r([NAV_ITEM]); });

      const syncWorkspaceWithUrl = Reflect.get(shell, 'syncWorkspaceWithUrl') as (url: string, navigatedAt?: number) => Promise<boolean>;
      const back = syncWorkspaceWithUrl.call(shell, '/app/portal/Overview', Date.now() + 1000);
      await Promise.resolve();

      expect(await nav.OpenAppFromChat({ AppNameOrID: 'Inbox', NavItemName: 'Overview' })).toBe(true);
      releasePortalNav();
      await back;
      expect(manager.GetTab(manager.GetActiveTabId()!)?.applicationId).toBe(inbox.ID);
    }

    // 5. H1b (R9): Cancelled programmatic navigateByUrl clears pendingProgrammaticUrlSync so subsequent Back cancels pending nav
    {
      const { nav, manager, appManager } = createNavigationService();
      const shell = createShell(nav, manager, appManager);
      Object.assign(shell, {
        HasZeroApplicationGrants: false,
        tabService: { SuppressNextResolve: vi.fn(), ConsumeRecordUrlReplacement: vi.fn(() => false) },
        router: { url: '/app/other', navigateByUrl: vi.fn(async () => false) },
      });
      Object.assign(appManager, { GetAppByPath: () => appManager.GetActiveApp() });

      nav.OpenNavItem('app-1', NAV_ITEM, 'blue');
      const syncUrlWithWorkspace = Reflect.get(shell, 'syncUrlWithWorkspace') as (cfg: unknown) => Promise<void>;
      await syncUrlWithWorkspace.call(shell, manager.GetConfiguration()!);

      const pending = nav.CancelPendingNavigation();
      const syncWorkspaceWithUrl = Reflect.get(shell, 'syncWorkspaceWithUrl') as (url: string, navigatedAt?: number) => Promise<boolean>;
      await syncWorkspaceWithUrl.call(shell, '/app/portal/overview', Date.now() + 1000);
      expect(pending.IsStale()).toBe(true);
    }
  });
});
