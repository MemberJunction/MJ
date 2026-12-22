import { describe, expect, it, vi } from 'vitest';
import type { ElectronApplicationMenuItem } from '../contracts/electron-host.js';
import {
    BuildDesktopApplicationMenuTemplate,
    BuildNativeContextMenuTemplate,
    InstallDesktopApplicationMenu,
} from '../main/desktop-menu.js';
import type { DesktopShellMenuAction } from '../preload/desktop-preload-bridge.js';
import { FakeApplicationMenuHost } from './test-fakes.js';

function collectAccelerators(items: readonly ElectronApplicationMenuItem[]): string[] {
    const accelerators: string[] = [];
    for (const item of items) {
        if (item.Accelerator) {
            accelerators.push(item.Accelerator);
        }
        if (item.Submenu) {
            accelerators.push(...collectAccelerators(item.Submenu));
        }
    }
    return accelerators;
}

describe('Desktop Native Application Menu Builder', () => {
    it('builds legacy macOS App/File/Edit/View/Window/Help menus with native Edit roles and wires callbacks', () => {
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
        expect(fileMenu?.Submenu?.find((item) => item.Id === 'file-close')?.Role).toBe('close');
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
        const legacyTearOff = windowMenu?.Submenu?.find((item) => item.Id === 'window-tearoff-dashboard');
        expect(legacyTearOff?.Accelerator).toBe('CmdOrCtrl+Shift+T');
        legacyTearOff?.OnClick?.();
        expect(onTearOff).toHaveBeenCalledTimes(1);

        const helpMenu = template.find((item) => item.Id === 'menu-help');
        helpMenu?.Submenu?.find((item) => item.Id === 'help-docs')?.OnClick?.();
        helpMenu?.Submenu?.find((item) => item.Id === 'help-check-updates')?.OnClick?.();
        expect(onOpenDocs).toHaveBeenCalledTimes(1);
        expect(onCheckUpdates).toHaveBeenCalledTimes(1);
    });

    it('builds legacy Windows/Linux File/Edit/View/Window/Help menus without a macOS App menu', () => {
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
        const windowMenu = template.find((item) => item.Id === 'menu-window');
        expect(windowMenu?.Submenu?.find((item) => item.Id === 'window-close')?.Role).toBe('close');
    });

    it('builds Explorer-native macOS menus with tab/omnibar/history/workspace callbacks and zero accelerator collisions', () => {
        const onCloseTab = vi.fn();
        const onReopenTab = vi.fn();
        const onOmnibar = vi.fn();
        const onBack = vi.fn();
        const onForward = vi.fn();
        const onTearOffTab = vi.fn();
        const onSwitchWorkspace = vi.fn();
        const onManageWorkspaces = vi.fn();

        const template = BuildDesktopApplicationMenuTemplate({
            Platform: 'darwin',
            AppName: 'Acme Desktop',
            OnNewWindow: () => undefined,
            OnQuickSummon: () => undefined,
            OnNavigateRoute: () => undefined,
            OnTearOffActiveDashboard: () => undefined,
            OnCheckForUpdates: () => undefined,
            OnOpenDocs: () => undefined,
            OnCloseTab: onCloseTab,
            OnReopenTab: onReopenTab,
            OnOmnibar: onOmnibar,
            OnNavigateBack: onBack,
            OnNavigateForward: onForward,
            OnTearOffActiveTab: onTearOffTab,
            OnSwitchWorkspace: onSwitchWorkspace,
            OnManageWorkspaces: onManageWorkspaces,
        });

        const appMenu = template.find((item) => item.Id === 'menu-app');
        expect(appMenu?.Label).toBe('Acme Desktop');
        appMenu?.Submenu?.find((item) => item.Id === 'app-switch-workspace')?.OnClick?.();
        appMenu?.Submenu?.find((item) => item.Id === 'app-manage-workspaces')?.OnClick?.();
        expect(onSwitchWorkspace).toHaveBeenCalledTimes(1);
        expect(onManageWorkspaces).toHaveBeenCalledTimes(1);

        const fileMenu = template.find((item) => item.Id === 'menu-file');
        expect(fileMenu?.Submenu?.find((item) => item.Role === 'close')).toBeUndefined();
        const closeTabItem = fileMenu?.Submenu?.find((item) => item.Id === 'file-close-tab');
        expect(closeTabItem?.Accelerator).toBe('CmdOrCtrl+W');
        closeTabItem?.OnClick?.();
        expect(onCloseTab).toHaveBeenCalledTimes(1);

        const reopenTabItem = fileMenu?.Submenu?.find((item) => item.Id === 'file-reopen-tab');
        expect(reopenTabItem?.Accelerator).toBe('CmdOrCtrl+Shift+T');
        reopenTabItem?.OnClick?.();
        expect(onReopenTab).toHaveBeenCalledTimes(1);

        fileMenu?.Submenu?.find((item) => item.Id === 'file-switch-workspace')?.OnClick?.();
        fileMenu?.Submenu?.find((item) => item.Id === 'file-manage-workspaces')?.OnClick?.();
        expect(onSwitchWorkspace).toHaveBeenCalledTimes(2);
        expect(onManageWorkspaces).toHaveBeenCalledTimes(2);

        const viewMenu = template.find((item) => item.Id === 'menu-view');
        const omnibarItem = viewMenu?.Submenu?.find((item) => item.Id === 'view-omnibar');
        const backItem = viewMenu?.Submenu?.find((item) => item.Id === 'view-nav-back');
        const forwardItem = viewMenu?.Submenu?.find((item) => item.Id === 'view-nav-forward');
        expect(omnibarItem?.Accelerator).toBe('CmdOrCtrl+K');
        expect(backItem?.Accelerator).toBe('CmdOrCtrl+[');
        expect(forwardItem?.Accelerator).toBe('CmdOrCtrl+]');
        omnibarItem?.OnClick?.();
        backItem?.OnClick?.();
        forwardItem?.OnClick?.();
        expect(onOmnibar).toHaveBeenCalledTimes(1);
        expect(onBack).toHaveBeenCalledTimes(1);
        expect(onForward).toHaveBeenCalledTimes(1);

        const windowMenu = template.find((item) => item.Id === 'menu-window');
        expect(windowMenu?.Submenu?.find((item) => item.Id === 'window-tearoff-dashboard')).toBeUndefined();
        const tearOffTabItem = windowMenu?.Submenu?.find((item) => item.Id === 'window-tearoff-tab');
        expect(tearOffTabItem?.Label).toBe('Tear Off Active Tab');
        expect(tearOffTabItem?.Accelerator).toBeUndefined();
        tearOffTabItem?.OnClick?.();
        expect(onTearOffTab).toHaveBeenCalledTimes(1);

        const accelerators = collectAccelerators(template);
        expect(new Set(accelerators).size).toBe(accelerators.length);
    });

    it('builds Explorer-native Windows/Linux menus without Ctrl+W collision on window-close', () => {
        const dispatched: DesktopShellMenuAction[] = [];
        const explicitCloseTab = vi.fn();

        const template = BuildDesktopApplicationMenuTemplate({
            Platform: 'win32',
            OnNewWindow: () => undefined,
            OnQuickSummon: () => undefined,
            OnNavigateRoute: () => undefined,
            OnTearOffActiveDashboard: () => undefined,
            OnCheckForUpdates: () => undefined,
            OnOpenDocs: () => undefined,
            OnCloseTab: explicitCloseTab,
            OnMenuAction: (action) => dispatched.push(action),
        });

        const fileMenu = template.find((item) => item.Id === 'menu-file');
        expect(fileMenu?.Submenu?.find((item) => item.Id === 'file-close-tab')?.Accelerator).toBe('CmdOrCtrl+W');
        expect(fileMenu?.Submenu?.find((item) => item.Id === 'file-quit')?.Role).toBe('quit');
        fileMenu?.Submenu?.find((item) => item.Id === 'file-close-tab')?.OnClick?.();
        fileMenu?.Submenu?.find((item) => item.Id === 'file-reopen-tab')?.OnClick?.();
        fileMenu?.Submenu?.find((item) => item.Id === 'file-switch-workspace')?.OnClick?.();
        fileMenu?.Submenu?.find((item) => item.Id === 'file-manage-workspaces')?.OnClick?.();

        const viewMenu = template.find((item) => item.Id === 'menu-view');
        viewMenu?.Submenu?.find((item) => item.Id === 'view-omnibar')?.OnClick?.();
        viewMenu?.Submenu?.find((item) => item.Id === 'view-nav-back')?.OnClick?.();
        viewMenu?.Submenu?.find((item) => item.Id === 'view-nav-forward')?.OnClick?.();

        const windowMenu = template.find((item) => item.Id === 'menu-window');
        const winClose = windowMenu?.Submenu?.find((item) => item.Id === 'window-close');
        expect(winClose?.Role).toBe('close');
        expect(winClose?.Accelerator).toBe('CmdOrCtrl+Shift+W');
        windowMenu?.Submenu?.find((item) => item.Id === 'window-tearoff-tab')?.OnClick?.();

        // Explicit OnCloseTab takes precedence and does not double-fire OnMenuAction
        expect(explicitCloseTab).toHaveBeenCalledTimes(1);
        expect(dispatched).toEqual([
            'reopen-tab',
            'switch-workspace',
            'manage-workspaces',
            'omnibar',
            'back',
            'forward',
            'tear-off-active-tab',
        ]);

        const accelerators = collectAccelerators(template);
        expect(new Set(accelerators).size).toBe(accelerators.length);
    });

    it('dispatches close-tab through OnMenuAction when OnCloseTab is omitted', () => {
        const dispatched: DesktopShellMenuAction[] = [];
        const template = BuildDesktopApplicationMenuTemplate({
            Platform: 'darwin',
            OnNewWindow: () => undefined,
            OnQuickSummon: () => undefined,
            OnNavigateRoute: () => undefined,
            OnTearOffActiveDashboard: () => undefined,
            OnCheckForUpdates: () => undefined,
            OnOpenDocs: () => undefined,
            OnMenuAction: (action) => dispatched.push(action),
        });

        const fileMenu = template.find((item) => item.Id === 'menu-file');
        fileMenu?.Submenu?.find((item) => item.Id === 'file-close-tab')?.OnClick?.();
        expect(dispatched).toEqual(['close-tab']);
    });
});

describe('BuildNativeContextMenuTemplate', () => {
    it('returns an empty menu when target is non-editable, unselected, has no link, and is not dev', () => {
        expect(BuildNativeContextMenuTemplate({})).toEqual([]);
        expect(BuildNativeContextMenuTemplate({ IsEditable: false, SelectionText: '', IsDev: false })).toEqual([]);
    });

    it('includes spellcheck suggestions, Cut/Copy/Paste/Select All, safe external link, and Inspect Element in dev', () => {
        const onReplace = vi.fn();
        const onOpenLink = vi.fn();
        const onInspect = vi.fn();

        const items = BuildNativeContextMenuTemplate({
            IsEditable: true,
            SelectionText: 'recieve',
            MisspelledWord: 'recieve',
            DictionarySuggestions: ['receive', 'relieve', '   '],
            LinkUrl: 'https://docs.memberjunction.org/getting-started',
            IsDev: true,
            OnReplaceMisspelling: onReplace,
            OnOpenLinkInBrowser: onOpenLink,
            OnInspectElement: onInspect,
        });

        // No leading, trailing, or consecutive duplicate separators
        expect(items[0]?.Type).not.toBe('separator');
        expect(items[items.length - 1]?.Type).not.toBe('separator');
        for (let i = 1; i < items.length; i++) {
            expect(items[i]?.Type === 'separator' && items[i - 1]?.Type === 'separator').toBe(false);
        }

        const spell0 = items.find((item) => item.Id === 'context-spell-0');
        expect(spell0?.Label).toBe('receive');
        spell0?.OnClick?.();
        expect(onReplace).toHaveBeenCalledWith('receive');
        expect(items.find((item) => item.Id === 'context-spell-2')).toBeUndefined();

        const cutItem = items.find((item) => item.Id === 'context-cut');
        const copyItem = items.find((item) => item.Id === 'context-copy');
        const pasteItem = items.find((item) => item.Id === 'context-paste');
        const selectAllItem = items.find((item) => item.Id === 'context-select-all');
        expect(cutItem).toMatchObject({ Role: 'cut', Enabled: true });
        expect(copyItem).toMatchObject({ Role: 'copy', Enabled: true });
        expect(pasteItem).toMatchObject({ Role: 'paste' });
        expect(selectAllItem).toMatchObject({ Role: 'selectAll' });

        const openLinkItem = items.find((item) => item.Id === 'context-open-link');
        expect(openLinkItem?.Label).toBe('Open Link in Browser');
        openLinkItem?.OnClick?.();
        expect(onOpenLink).toHaveBeenCalledWith('https://docs.memberjunction.org/getting-started');

        const inspectItem = items.find((item) => item.Id === 'context-inspect-element');
        expect(inspectItem?.Label).toBe('Inspect Element');
        inspectItem?.OnClick?.();
        expect(onInspect).toHaveBeenCalledTimes(1);
    });

    it('disables Cut/Copy for editable fields with empty selection and limits non-editable selection to Copy/Select All', () => {
        const editableEmpty = BuildNativeContextMenuTemplate({ IsEditable: true, SelectionText: '' });
        expect(editableEmpty.find((item) => item.Id === 'context-cut')?.Enabled).toBe(false);
        expect(editableEmpty.find((item) => item.Id === 'context-copy')?.Enabled).toBe(false);
        expect(editableEmpty.find((item) => item.Id === 'context-paste')?.Role).toBe('paste');

        const readOnlySelected = BuildNativeContextMenuTemplate({ IsEditable: false, SelectionText: 'Selected text' });
        expect(readOnlySelected.map((item) => item.Role)).toEqual(['copy', 'selectAll']);
    });

    it('accepts safe https/http/mailto LinkUrls and strictly rejects unsafe URL schemes', () => {
        for (const safeUrl of [
            'https://memberjunction.org',
            'http://localhost:4201/app',
            'mailto:support@memberjunction.org',
        ]) {
            const items = BuildNativeContextMenuTemplate({ LinkUrl: safeUrl });
            expect(items.find((item) => item.Id === 'context-open-link')?.Label).toBe('Open Link in Browser');
        }

        for (const unsafeUrl of [
            'javascript:alert(1)',
            'file:///etc/passwd',
            'data:text/html,<script>alert(1)</script>',
            'app://mj-shell/index.html',
            'mj://chat/123',
            'mailto:',
            'https://example.com/\ninjected',
            'not-a-valid-url',
        ]) {
            const items = BuildNativeContextMenuTemplate({ LinkUrl: unsafeUrl });
            expect(items.find((item) => item.Id === 'context-open-link')).toBeUndefined();
        }
    });
});
