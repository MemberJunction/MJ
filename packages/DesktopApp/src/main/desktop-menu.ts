/**
 * @fileoverview Native cross-platform Electron application menu builder for `@memberjunction/desktop-app`.
 *
 * Installs standard macOS App/File/Edit/View/Window/Help menus (enabling native Cmd+C/V/X/A/Z/Q/W/R,
 * New Window, Quick Summon, route shortcuts, and dashboard tear-off) as well as Windows/Linux equivalents.
 */

import type {
    DesktopPlatform,
    ElectronApplicationMenuHost,
    ElectronApplicationMenuItem,
} from '../contracts/electron-host.js';

/** Callbacks invoked by native OS application menu items. */
export interface DesktopApplicationMenuCallbacks {
    readonly Platform: DesktopPlatform;
    readonly AppName?: string;
    readonly OnNewWindow: () => void;
    readonly OnQuickSummon: () => void;
    readonly OnNavigateRoute: (route: 'chat' | 'dashboards' | 'explorer') => void;
    readonly OnTearOffActiveDashboard: () => void;
    readonly OnCheckForUpdates: () => void;
    readonly OnOpenDocs: () => void;
}

/**
 * Constructs the native Electron application menu template tailored to macOS (`darwin`)
 * or Windows/Linux (`win32`/`linux`), preserving standard OS edit/clipboard roles.
 */
export function BuildDesktopApplicationMenuTemplate(
    options: DesktopApplicationMenuCallbacks
): readonly ElectronApplicationMenuItem[] {
    const appName = options.AppName ?? 'MemberJunction';
    const isMac = options.Platform === 'darwin';
    const items: ElectronApplicationMenuItem[] = [];

    if (isMac) {
        items.push(buildMacAppSubmenu(appName, options));
    }

    items.push(
        buildFileSubmenu(isMac, options),
        buildEditSubmenu(isMac),
        buildViewSubmenu(options),
        buildWindowSubmenu(isMac, options),
        buildHelpSubmenu(options)
    );

    return items;
}

/** Builds and installs the native OS application menu on {@link ElectronApplicationMenuHost}. */
export function InstallDesktopApplicationMenu(
    menuHost: ElectronApplicationMenuHost,
    options: DesktopApplicationMenuCallbacks
): readonly ElectronApplicationMenuItem[] {
    const template = BuildDesktopApplicationMenuTemplate(options);
    menuHost.SetApplicationMenu(template);
    return template;
}

function buildMacAppSubmenu(
    appName: string,
    options: DesktopApplicationMenuCallbacks
): ElectronApplicationMenuItem {
    return {
        Id: 'menu-app',
        Label: appName,
        Type: 'submenu',
        Submenu: [
            { Id: 'app-about', Role: 'about', Label: `About ${appName}` },
            {
                Id: 'app-check-updates',
                Label: 'Check for Updates...',
                OnClick: options.OnCheckForUpdates,
            },
            { Type: 'separator' },
            { Id: 'app-services', Role: 'services' },
            { Type: 'separator' },
            { Id: 'app-hide', Role: 'hide' },
            { Id: 'app-hide-others', Role: 'hideOthers' },
            { Id: 'app-unhide', Role: 'unhide' },
            { Type: 'separator' },
            { Id: 'app-quit', Role: 'quit' },
        ],
    };
}

function buildFileSubmenu(
    isMac: boolean,
    options: DesktopApplicationMenuCallbacks
): ElectronApplicationMenuItem {
    const submenu: ElectronApplicationMenuItem[] = [
        {
            Id: 'file-new-window',
            Label: 'New Window',
            Accelerator: 'CmdOrCtrl+N',
            OnClick: options.OnNewWindow,
        },
        {
            Id: 'file-quick-summon',
            Label: 'Quick Summon Chat & Voice',
            Accelerator: isMac ? 'Option+Space' : 'Alt+Space',
            OnClick: options.OnQuickSummon,
        },
        { Type: 'separator' },
        isMac
            ? { Id: 'file-close', Role: 'close' }
            : { Id: 'file-quit', Role: 'quit' },
    ];
    return {
        Id: 'menu-file',
        Label: 'File',
        Type: 'submenu',
        Submenu: submenu,
    };
}

function buildEditSubmenu(isMac: boolean): ElectronApplicationMenuItem {
    const submenu: ElectronApplicationMenuItem[] = [
        { Id: 'edit-undo', Role: 'undo' },
        { Id: 'edit-redo', Role: 'redo' },
        { Type: 'separator' },
        { Id: 'edit-cut', Role: 'cut' },
        { Id: 'edit-copy', Role: 'copy' },
        { Id: 'edit-paste', Role: 'paste' },
        ...(isMac
            ? [{ Id: 'edit-paste-match-style', Role: 'pasteAndMatchStyle' }]
            : []),
        { Id: 'edit-delete', Role: 'delete' },
        { Type: 'separator' },
        { Id: 'edit-select-all', Role: 'selectAll' },
    ];
    return {
        Id: 'menu-edit',
        Label: 'Edit',
        Type: 'submenu',
        Submenu: submenu,
    };
}

function buildViewSubmenu(options: DesktopApplicationMenuCallbacks): ElectronApplicationMenuItem {
    return {
        Id: 'menu-view',
        Label: 'View',
        Type: 'submenu',
        Submenu: [
            {
                Id: 'view-nav-chat',
                Label: 'Chat & Conversations',
                Accelerator: 'CmdOrCtrl+1',
                OnClick: () => options.OnNavigateRoute('chat'),
            },
            {
                Id: 'view-nav-dashboards',
                Label: 'Dashboards',
                Accelerator: 'CmdOrCtrl+2',
                OnClick: () => options.OnNavigateRoute('dashboards'),
            },
            {
                Id: 'view-nav-explorer',
                Label: 'Data Explorer',
                Accelerator: 'CmdOrCtrl+3',
                OnClick: () => options.OnNavigateRoute('explorer'),
            },
            { Type: 'separator' },
            { Id: 'view-reload', Role: 'reload' },
            { Id: 'view-force-reload', Role: 'forceReload' },
            { Id: 'view-devtools', Role: 'toggleDevTools' },
            { Type: 'separator' },
            { Id: 'view-reset-zoom', Role: 'resetZoom' },
            { Id: 'view-zoom-in', Role: 'zoomIn' },
            { Id: 'view-zoom-out', Role: 'zoomOut' },
            { Type: 'separator' },
            { Id: 'view-fullscreen', Role: 'togglefullscreen' },
        ],
    };
}

function buildWindowSubmenu(
    isMac: boolean,
    options: DesktopApplicationMenuCallbacks
): ElectronApplicationMenuItem {
    const submenu: ElectronApplicationMenuItem[] = [
        { Id: 'window-minimize', Role: 'minimize' },
        { Id: 'window-zoom', Role: 'zoom' },
        { Type: 'separator' },
        {
            Id: 'window-tearoff-dashboard',
            Label: 'Tear Off Active Dashboard',
            Accelerator: 'CmdOrCtrl+Shift+T',
            OnClick: options.OnTearOffActiveDashboard,
        },
        ...(isMac
            ? [
                  { Type: 'separator' as const },
                  { Id: 'window-front', Role: 'front' },
              ]
            : [{ Id: 'window-close', Role: 'close' }]),
    ];
    return {
        Id: 'menu-window',
        Label: 'Window',
        Type: 'submenu',
        Submenu: submenu,
    };
}

function buildHelpSubmenu(options: DesktopApplicationMenuCallbacks): ElectronApplicationMenuItem {
    return {
        Id: 'menu-help',
        Label: 'Help',
        Type: 'submenu',
        Submenu: [
            {
                Id: 'help-docs',
                Label: 'MemberJunction Documentation',
                OnClick: options.OnOpenDocs,
            },
            {
                Id: 'help-check-updates',
                Label: 'Check for Updates...',
                OnClick: options.OnCheckForUpdates,
            },
        ],
    };
}
