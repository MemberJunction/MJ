import '@angular/compiler';
import { describe, it, expect, vi } from 'vitest';
import { Subject } from 'rxjs';
import { WorkspaceStateManager, CreateDefaultWorkspaceConfiguration } from '@memberjunction/ng-base-application';
import type { NavItem } from '@memberjunction/ng-base-application';
import { NavigationService, type BeforeNavigateEvent } from '@memberjunction/ng-shared';
import { ShellComponent } from './shell.component';

const NAV_ITEM: NavItem = { Label: 'Overview', ResourceType: 'Custom', DriverClass: 'OverviewResource', isDefault: true };

function createNavigationService(): { nav: NavigationService; manager: WorkspaceStateManager } {
  const manager = new WorkspaceStateManager();
  manager.UpdateConfiguration(CreateDefaultWorkspaceConfiguration());
  const app = { ID: 'app-1', Name: 'Portal', GetColor: () => 'var(--mj-brand-primary)' };
  const nav = Object.create(NavigationService.prototype) as NavigationService;
  Object.assign(nav, {
    dashboardEditModeRequests: new Subject<string>(),
    beforeNavigate$: new Subject<BeforeNavigateEvent>(),
    workspaceManager: manager,
    appManager: {
      GetAppById: () => app,
      GetAppByName: () => app,
      GetActiveApp: () => app,
    },
    shiftKeyPressed: false,
    ShiftClickOpensNewTab: true,
  });
  return { nav, manager };
}

function createShell(nav: NavigationService): ShellComponent {
  const shell = Object.create(ShellComponent.prototype) as ShellComponent;
  Object.assign(shell, {
    navigationService: nav,
    ActiveApp: { ID: 'app-1', Name: 'Portal', GetColor: () => 'var(--mj-brand-primary)' },
    CloseMobileNav: vi.fn(),
    ToggleSearch: vi.fn(),
    showNotifications: vi.fn(),
    refreshMenuElements: vi.fn(),
    cdr: { detectChanges: vi.fn(), markForCheck: vi.fn() },
    userMenu: {
      GetMenuItems: () => [{ id: 'profile', adminOnly: false, developerOnly: false }],
      HandleItemClick: vi.fn(async () => ({ success: true, closeMenu: true })),
    },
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
    expect(manager.GetConfiguration().tabs).toHaveLength(0);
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
});
