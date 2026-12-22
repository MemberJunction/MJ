import { describe, it, expect, vi } from 'vitest';
import type { ViewContainerRef } from '@angular/core';
import type { UserInfo } from '@memberjunction/core';
import type { MJUserEntity } from '@memberjunction/core-entities';
import { BaseUserMenu } from '../lib/user-menu/base-user-menu';
import { IsUserMenuItem, type UserMenuContext, type UserMenuItem } from '../lib/user-menu/user-menu.types';

function createContext(overrides: Partial<UserMenuContext> = {}): UserMenuContext {
  return {
    user: { Name: 'Ada Lovelace' } as UserInfo,
    userEntity: { Name: 'Ada Lovelace', Email: 'ada@example.com' } as MJUserEntity,
    shell: {},
    viewContainerRef: {} as ViewContainerRef,
    isDeveloper: false,
    developerModeEnabled: false,
    currentApplication: null,
    workspaceManager: { GetConfiguration: () => null },
    authService: { logout: vi.fn() },
    openSettings: vi.fn(),
    ...overrides,
  };
}

function getVisibleItems(menu: BaseUserMenu): UserMenuItem[] {
  return menu.GetMenuElements().filter(IsUserMenuItem);
}

describe('BaseUserMenu — Desktop Host Items', () => {
  const DESKTOP_ITEM_IDS = ['switch-workspace', 'manage-workspaces', 'check-for-updates'] as const;

  it('hides desktop menu items when isDesktopHost is omitted (web default)', async () => {
    const menu = new BaseUserMenu();
    await menu.Initialize(createContext());

    const visibleIds = getVisibleItems(menu).map(item => item.id);
    for (const id of DESKTOP_ITEM_IDS) {
      expect(visibleIds).not.toContain(id);
    }

    const clickResult = await menu.HandleItemClick('switch-workspace');
    expect(clickResult.success).toBe(false);
    expect(clickResult.closeMenu).toBe(false);
  });

  it('hides desktop menu items when isDesktopHost is explicitly false', async () => {
    const switchWorkspace = vi.fn();
    const manageWorkspaces = vi.fn();
    const checkForUpdates = vi.fn();

    const menu = new BaseUserMenu();
    await menu.Initialize(createContext({
      isDesktopHost: false,
      switchWorkspace,
      manageWorkspaces,
      checkForUpdates,
    }));

    const visibleIds = getVisibleItems(menu).map(item => item.id);
    for (const id of DESKTOP_ITEM_IDS) {
      expect(visibleIds).not.toContain(id);
      const result = await menu.HandleItemClick(id);
      expect(result.success).toBe(false);
    }

    expect(switchWorkspace).not.toHaveBeenCalled();
    expect(manageWorkspaces).not.toHaveBeenCalled();
    expect(checkForUpdates).not.toHaveBeenCalled();
  });

  it('shows desktop items in the system group when isDesktopHost is true', async () => {
    const menu = new BaseUserMenu();
    await menu.Initialize(createContext({ isDesktopHost: true }));

    const visibleItems = getVisibleItems(menu);
    const switchItem = visibleItems.find(item => item.id === 'switch-workspace');
    const manageItem = visibleItems.find(item => item.id === 'manage-workspaces');
    const updatesItem = visibleItems.find(item => item.id === 'check-for-updates');

    expect(switchItem).toMatchObject({
      id: 'switch-workspace',
      label: 'Switch Workspace...',
      icon: 'fa-solid fa-repeat',
      group: 'system',
      visible: true,
      enabled: true,
    });
    expect(manageItem).toMatchObject({
      id: 'manage-workspaces',
      label: 'Manage Workspaces',
      icon: 'fa-solid fa-layer-group',
      group: 'system',
      visible: true,
      enabled: true,
    });
    expect(updatesItem).toMatchObject({
      id: 'check-for-updates',
      label: 'Check for Updates...',
      icon: 'fa-solid fa-arrows-rotate',
      group: 'system',
      visible: true,
      enabled: true,
    });
  });

  it('keeps desktop items visible even when showAdminMenuItems is false', async () => {
    const menu = new BaseUserMenu();
    await menu.Initialize(createContext({
      isDesktopHost: true,
      showAdminMenuItems: false,
    }));

    const visibleIds = getVisibleItems(menu).map(item => item.id);
    for (const id of DESKTOP_ITEM_IDS) {
      expect(visibleIds).toContain(id);
    }
  });

  it('invokes switchWorkspace, manageWorkspaces, and checkForUpdates callbacks cleanly', async () => {
    const switchWorkspace = vi.fn(async () => true);
    const manageWorkspaces = vi.fn(async () => true);
    const checkForUpdates = vi.fn(async () => undefined);

    const menu = new BaseUserMenu();
    await menu.Initialize(createContext({
      isDesktopHost: true,
      switchWorkspace,
      manageWorkspaces,
      checkForUpdates,
    }));

    const switchResult = await menu.HandleItemClick('switch-workspace');
    expect(switchWorkspace).toHaveBeenCalledTimes(1);
    expect(switchResult).toEqual({ success: true, closeMenu: true });

    const manageResult = await menu.HandleItemClick('manage-workspaces');
    expect(manageWorkspaces).toHaveBeenCalledTimes(1);
    expect(manageResult).toEqual({ success: true, closeMenu: true });

    const updateResult = await menu.HandleItemClick('check-for-updates');
    expect(checkForUpdates).toHaveBeenCalledTimes(1);
    expect(updateResult).toEqual({ success: true, closeMenu: true });
  });

  it('propagates false return value from switchWorkspace and manageWorkspaces callbacks', async () => {
    const menu = new BaseUserMenu();
    await menu.Initialize(createContext({
      isDesktopHost: true,
      switchWorkspace: vi.fn(async () => false),
      manageWorkspaces: vi.fn(async () => false),
    }));

    const switchResult = await menu.HandleItemClick('switch-workspace');
    expect(switchResult).toEqual({ success: false, closeMenu: true });

    const manageResult = await menu.HandleItemClick('manage-workspaces');
    expect(manageResult).toEqual({ success: false, closeMenu: true });
  });

  it('falls back to shell signal messages when desktop callbacks are not provided', async () => {
    const menu = new BaseUserMenu();
    await menu.Initialize(createContext({ isDesktopHost: true }));

    expect(await menu.HandleItemClick('switch-workspace')).toEqual({
      success: true,
      closeMenu: true,
      message: 'switch-workspace',
    });
    expect(await menu.HandleItemClick('manage-workspaces')).toEqual({
      success: true,
      closeMenu: true,
      message: 'manage-workspaces',
    });
    expect(await menu.HandleItemClick('check-for-updates')).toEqual({
      success: true,
      closeMenu: true,
      message: 'check-for-updates',
    });
  });
});
