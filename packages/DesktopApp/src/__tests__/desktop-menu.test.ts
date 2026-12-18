import { describe, expect, it, vi } from 'vitest';
import {
    BuildDesktopApplicationMenuTemplate,
    InstallDesktopApplicationMenu,
} from '../main/desktop-menu.js';
import { FakeApplicationMenuHost } from './test-fakes.js';

describe('Desktop Native Application Menu Builder', () => {
    it('builds macOS App/File/Edit/View/Window/Help menus with native Edit roles and wires callbacks', () => {
        const onNewWindow = vi.fn();
        const onQuickSummon = vi.fn();
        const onNavigateRoute = vi.fn();
        const onTearOff = vi.fn();
        const onCheckUpdates = vi.fn();
        const onOpenDocs = vi.fn();

        const menuHost = new FakeApplicationMenuHost();
        const template = InstallDesktopApplicationMenu(menuHost, {
            Platform: 'darwin',
            OnNewWindow: onNewWindow,
            OnQuickSummon: onQuickSummon,
            OnNavigateRoute: onNavigateRoute,
            OnTearOffActiveDashboard: onTearOff,
            OnCheckForUpdates: onCheckUpdates,
            OnOpenDocs: onOpenDocs,
        });

        expect(menuHost.GetApplicationMenuLabels()).toEqual([
            'MemberJunction',
            'File',
            'Edit',
            'View',
            'Window',
            'Help',
        ]);

        const editMenu = template.find((item) => item.Id === 'menu-edit');
        const editRoles = (editMenu?.Submenu ?? []).map((item) => item.Role).filter(Boolean);
        expect(editRoles).toEqual(
            expect.arrayContaining(['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll'])
        );

        const fileMenu = template.find((item) => item.Id === 'menu-file');
        fileMenu?.Submenu?.find((item) => item.Id === 'file-new-window')?.OnClick?.();
        fileMenu?.Submenu?.find((item) => item.Id === 'file-quick-summon')?.OnClick?.();
        expect(onNewWindow).toHaveBeenCalledTimes(1);
        expect(onQuickSummon).toHaveBeenCalledTimes(1);

        const viewMenu = template.find((item) => item.Id === 'menu-view');
        viewMenu?.Submenu?.find((item) => item.Id === 'view-nav-chat')?.OnClick?.();
        viewMenu?.Submenu?.find((item) => item.Id === 'view-nav-dashboards')?.OnClick?.();
        viewMenu?.Submenu?.find((item) => item.Id === 'view-nav-explorer')?.OnClick?.();
        expect(onNavigateRoute).toHaveBeenNthCalledWith(1, 'chat');
        expect(onNavigateRoute).toHaveBeenNthCalledWith(2, 'dashboards');
        expect(onNavigateRoute).toHaveBeenNthCalledWith(3, 'explorer');

        const windowMenu = template.find((item) => item.Id === 'menu-window');
        windowMenu?.Submenu?.find((item) => item.Id === 'window-tearoff-dashboard')?.OnClick?.();
        expect(onTearOff).toHaveBeenCalledTimes(1);

        const helpMenu = template.find((item) => item.Id === 'menu-help');
        helpMenu?.Submenu?.find((item) => item.Id === 'help-docs')?.OnClick?.();
        helpMenu?.Submenu?.find((item) => item.Id === 'help-check-updates')?.OnClick?.();
        expect(onOpenDocs).toHaveBeenCalledTimes(1);
        expect(onCheckUpdates).toHaveBeenCalledTimes(1);
    });

    it('builds Windows/Linux File/Edit/View/Window/Help menus without a macOS App menu', () => {
        const template = BuildDesktopApplicationMenuTemplate({
            Platform: 'win32',
            OnNewWindow: () => undefined,
            OnQuickSummon: () => undefined,
            OnNavigateRoute: () => undefined,
            OnTearOffActiveDashboard: () => undefined,
            OnCheckForUpdates: () => undefined,
            OnOpenDocs: () => undefined,
        });
        expect(template.map((item) => item.Label)).toEqual([
            'File',
            'Edit',
            'View',
            'Window',
            'Help',
        ]);
    });
});
