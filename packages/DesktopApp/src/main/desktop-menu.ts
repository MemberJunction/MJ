/**
 * @fileoverview Native cross-platform Electron application menu and context menu builders for
 * `@memberjunction/desktop-app`.
 *
 * Installs standard macOS App/File/Edit/View/Window/Help menus (enabling native Cmd+C/V/X/A/Z/Q/W/R,
 * New Window, Quick Summon, Explorer-native tab/omnibar/history/workspace actions, route shortcuts,
 * and tab/dashboard tear-off) as well as Windows/Linux equivalents and right-click context menus.
 */

import type {
    DesktopPlatform,
    ElectronApplicationMenuHost,
    ElectronApplicationMenuItem,
} from '../contracts/electron-host.js';
import type { DesktopShellMenuAction } from '../preload/desktop-preload-bridge.js';

const CONTEXT_MENU_CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;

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
    readonly OnCloseTab?: () => void;
    readonly OnReopenTab?: () => void;
    readonly OnOmnibar?: () => void;
    readonly OnNavigateBack?: () => void;
    readonly OnNavigateForward?: () => void;
    readonly OnTearOffActiveTab?: () => void;
    readonly OnSwitchWorkspace?: () => void;
    readonly OnManageWorkspaces?: () => void;
    readonly OnMenuAction?: (action: DesktopShellMenuAction) => void;
}

/** Input parameters describing the right-clicked DOM target for {@link BuildNativeContextMenuTemplate}. */
export interface DesktopContextMenuParams {
    readonly IsEditable?: boolean;
    readonly SelectionText?: string;
    readonly DictionarySuggestions?: readonly string[];
    readonly MisspelledWord?: string;
    readonly LinkUrl?: string;
    readonly IsDev?: boolean;
    readonly OnReplaceMisspelling?: (suggestion: string) => void;
    readonly OnOpenLinkInBrowser?: (url: string) => void;
    readonly OnInspectElement?: () => void;
}

/**
 * Constructs the native Electron application menu template tailored to macOS (`darwin`)
 * or Windows/Linux (`win32`/`linux`), preserving standard OS edit/clipboard roles and
 * supporting both legacy and Explorer-native tab/workspace actions.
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
        buildHelpSubmenu(appName, options)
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

/**
 * Builds a pure native right-click context menu template for Electron `webContents` `context-menu`
 * events: spellcheck dictionary suggestions, Cut/Copy/Paste/Select All when editable/selected,
 * safe external "Open Link in Browser", and "Inspect Element" in development mode.
 */
export function BuildNativeContextMenuTemplate(
    params: DesktopContextMenuParams
): readonly ElectronApplicationMenuItem[] {
    const sections: Array<readonly ElectronApplicationMenuItem[]> = [
        buildSpellcheckContextItems(params),
        buildEditContextItems(params),
        buildLinkContextItems(params),
        buildDevContextItems(params),
    ];
    return joinContextMenuSections(sections);
}

function resolveMenuActionHandler(
    explicitHandler: (() => void) | undefined,
    onMenuAction: ((action: DesktopShellMenuAction) => void) | undefined,
    action: DesktopShellMenuAction
): (() => void) | undefined {
    if (explicitHandler) {
        return explicitHandler;
    }
    if (onMenuAction) {
        return () => onMenuAction(action);
    }
    return undefined;
}

function buildWorkspaceMenuItems(
    idPrefix: 'app' | 'file',
    options: DesktopApplicationMenuCallbacks
): ElectronApplicationMenuItem[] {
    const switchHandler = resolveMenuActionHandler(
        options.OnSwitchWorkspace,
        options.OnMenuAction,
        'switch-workspace'
    );
    const manageHandler = resolveMenuActionHandler(
        options.OnManageWorkspaces,
        options.OnMenuAction,
        'manage-workspaces'
    );
    const items: ElectronApplicationMenuItem[] = [];
    if (switchHandler) {
        items.push({
            Id: `${idPrefix}-switch-workspace`,
            Label: 'Switch Workspace...',
            OnClick: switchHandler,
        });
    }
    if (manageHandler) {
        items.push({
            Id: `${idPrefix}-manage-workspaces`,
            Label: 'Manage Workspaces...',
            OnClick: manageHandler,
        });
    }
    return items;
}

function buildMacAppSubmenu(
    appName: string,
    options: DesktopApplicationMenuCallbacks
): ElectronApplicationMenuItem {
    const workspaceItems = buildWorkspaceMenuItems('app', options);
    const submenu: ElectronApplicationMenuItem[] = [
        { Id: 'app-about', Role: 'about', Label: `About ${appName}` },
        {
            Id: 'app-check-updates',
            Label: 'Check for Updates...',
            OnClick: options.OnCheckForUpdates,
        },
        ...(workspaceItems.length > 0 ? [{ Type: 'separator' as const }, ...workspaceItems] : []),
        { Type: 'separator' },
        { Id: 'app-services', Role: 'services' },
        { Type: 'separator' },
        { Id: 'app-hide', Role: 'hide' },
        { Id: 'app-hide-others', Role: 'hideOthers' },
        { Id: 'app-unhide', Role: 'unhide' },
        { Type: 'separator' },
        { Id: 'app-quit', Role: 'quit' },
    ];
    return {
        Id: 'menu-app',
        Label: appName,
        Type: 'submenu',
        Submenu: submenu,
    };
}

function buildFileSubmenu(
    isMac: boolean,
    options: DesktopApplicationMenuCallbacks
): ElectronApplicationMenuItem {
    const closeTabHandler = resolveMenuActionHandler(options.OnCloseTab, options.OnMenuAction, 'close-tab');
    const reopenTabHandler = resolveMenuActionHandler(options.OnReopenTab, options.OnMenuAction, 'reopen-tab');
    const workspaceItems = buildWorkspaceMenuItems('file', options);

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
    ];

    if (reopenTabHandler) {
        submenu.push({
            Id: 'file-reopen-tab',
            Label: 'Reopen Closed Tab',
            Accelerator: 'CmdOrCtrl+Shift+T',
            OnClick: reopenTabHandler,
        });
    }

    if (workspaceItems.length > 0) {
        submenu.push({ Type: 'separator' }, ...workspaceItems);
    }

    submenu.push({ Type: 'separator' }, ...buildFileCloseItems(isMac, closeTabHandler));

    return {
        Id: 'menu-file',
        Label: 'File',
        Type: 'submenu',
        Submenu: submenu,
    };
}

function buildFileCloseItems(
    isMac: boolean,
    closeTabHandler: (() => void) | undefined
): ElectronApplicationMenuItem[] {
    if (closeTabHandler) {
        const items: ElectronApplicationMenuItem[] = [
            {
                Id: 'file-close-tab',
                Label: 'Close Tab',
                Accelerator: 'CmdOrCtrl+W',
                OnClick: closeTabHandler,
            },
        ];
        if (!isMac) {
            items.push({ Id: 'file-quit', Role: 'quit' });
        }
        return items;
    }
    return [isMac ? { Id: 'file-close', Role: 'close' } : { Id: 'file-quit', Role: 'quit' }];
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

function buildViewExplorerNavItems(
    options: DesktopApplicationMenuCallbacks
): ElectronApplicationMenuItem[] {
    const omnibarHandler = resolveMenuActionHandler(options.OnOmnibar, options.OnMenuAction, 'omnibar');
    const backHandler = resolveMenuActionHandler(options.OnNavigateBack, options.OnMenuAction, 'back');
    const forwardHandler = resolveMenuActionHandler(options.OnNavigateForward, options.OnMenuAction, 'forward');

    const items: ElectronApplicationMenuItem[] = [];
    if (omnibarHandler) {
        items.push({
            Id: 'view-omnibar',
            Label: 'Search / Omnibar...',
            Accelerator: 'CmdOrCtrl+K',
            OnClick: omnibarHandler,
        });
    }
    if (backHandler) {
        items.push({
            Id: 'view-nav-back',
            Label: 'Back',
            Accelerator: 'CmdOrCtrl+[',
            OnClick: backHandler,
        });
    }
    if (forwardHandler) {
        items.push({
            Id: 'view-nav-forward',
            Label: 'Forward',
            Accelerator: 'CmdOrCtrl+]',
            OnClick: forwardHandler,
        });
    }
    return items;
}

function buildViewSubmenu(options: DesktopApplicationMenuCallbacks): ElectronApplicationMenuItem {
    const explorerNavItems = buildViewExplorerNavItems(options);
    return {
        Id: 'menu-view',
        Label: 'View',
        Type: 'submenu',
        Submenu: [
            ...(explorerNavItems.length > 0 ? [...explorerNavItems, { Type: 'separator' as const }] : []),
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

function buildWindowTearOffItems(
    options: DesktopApplicationMenuCallbacks
): ElectronApplicationMenuItem[] {
    const reopenTabHandler = resolveMenuActionHandler(options.OnReopenTab, options.OnMenuAction, 'reopen-tab');
    const tearOffTabHandler = resolveMenuActionHandler(
        options.OnTearOffActiveTab,
        options.OnMenuAction,
        'tear-off-active-tab'
    );

    if (reopenTabHandler) {
        return [
            {
                Id: 'window-tearoff-tab',
                Label: 'Tear Off Active Tab',
                OnClick: tearOffTabHandler ?? options.OnTearOffActiveDashboard,
            },
        ];
    }

    const items: ElectronApplicationMenuItem[] = [
        {
            Id: 'window-tearoff-dashboard',
            Label: 'Tear Off Active Dashboard',
            Accelerator: 'CmdOrCtrl+Shift+T',
            OnClick: options.OnTearOffActiveDashboard,
        },
    ];
    if (tearOffTabHandler) {
        items.push({
            Id: 'window-tearoff-tab',
            Label: 'Tear Off Active Tab',
            OnClick: tearOffTabHandler,
        });
    }
    return items;
}

function buildWindowSubmenu(
    isMac: boolean,
    options: DesktopApplicationMenuCallbacks
): ElectronApplicationMenuItem {
    const closeTabHandler = resolveMenuActionHandler(options.OnCloseTab, options.OnMenuAction, 'close-tab');
    const nonMacCloseItem: ElectronApplicationMenuItem = closeTabHandler
        ? {
              Id: 'window-close',
              Label: 'Close Window',
              Accelerator: 'CmdOrCtrl+Shift+W',
              Role: 'close',
          }
        : { Id: 'window-close', Role: 'close' };

    const submenu: ElectronApplicationMenuItem[] = [
        { Id: 'window-minimize', Role: 'minimize' },
        { Id: 'window-zoom', Role: 'zoom' },
        { Type: 'separator' },
        ...buildWindowTearOffItems(options),
        ...(isMac
            ? [
                  { Type: 'separator' as const },
                  { Id: 'window-front', Role: 'front' },
              ]
            : [nonMacCloseItem]),
    ];
    return {
        Id: 'menu-window',
        Label: 'Window',
        Type: 'submenu',
        Submenu: submenu,
    };
}

function buildHelpSubmenu(
    appName: string,
    options: DesktopApplicationMenuCallbacks
): ElectronApplicationMenuItem {
    return {
        Id: 'menu-help',
        Label: 'Help',
        Type: 'submenu',
        Submenu: [
            {
                Id: 'help-docs',
                Label: `${appName} Documentation`,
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

function buildSpellcheckContextItems(
    params: DesktopContextMenuParams
): readonly ElectronApplicationMenuItem[] {
    if (!params.DictionarySuggestions || params.DictionarySuggestions.length === 0) {
        return [];
    }
    const items: ElectronApplicationMenuItem[] = [];
    for (let i = 0; i < params.DictionarySuggestions.length; i++) {
        const suggestion = params.DictionarySuggestions[i]?.trim();
        if (!suggestion) {
            continue;
        }
        items.push({
            Id: `context-spell-${i}`,
            Label: suggestion,
            ...(params.OnReplaceMisspelling
                ? { OnClick: () => params.OnReplaceMisspelling?.(suggestion) }
                : {}),
        });
    }
    return items;
}

function buildEditContextItems(
    params: DesktopContextMenuParams
): readonly ElectronApplicationMenuItem[] {
    const hasSelection = typeof params.SelectionText === 'string' && params.SelectionText.length > 0;
    if (params.IsEditable) {
        return [
            { Id: 'context-cut', Role: 'cut', Enabled: hasSelection },
            { Id: 'context-copy', Role: 'copy', Enabled: hasSelection },
            { Id: 'context-paste', Role: 'paste' },
            { Id: 'context-select-all', Role: 'selectAll' },
        ];
    }
    if (hasSelection) {
        return [
            { Id: 'context-copy', Role: 'copy' },
            { Id: 'context-select-all', Role: 'selectAll' },
        ];
    }
    return [];
}

function buildLinkContextItems(
    params: DesktopContextMenuParams
): readonly ElectronApplicationMenuItem[] {
    const safeUrl = sanitizeContextMenuLinkUrl(params.LinkUrl);
    if (!safeUrl) {
        return [];
    }
    return [
        {
            Id: 'context-open-link',
            Label: 'Open Link in Browser',
            ...(params.OnOpenLinkInBrowser
                ? { OnClick: () => params.OnOpenLinkInBrowser?.(safeUrl) }
                : {}),
        },
    ];
}

function buildDevContextItems(
    params: DesktopContextMenuParams
): readonly ElectronApplicationMenuItem[] {
    if (params.IsDev !== true) {
        return [];
    }
    return [
        {
            Id: 'context-inspect-element',
            Label: 'Inspect Element',
            ...(params.OnInspectElement ? { OnClick: params.OnInspectElement } : {}),
        },
    ];
}

function joinContextMenuSections(
    sections: readonly (readonly ElectronApplicationMenuItem[])[]
): readonly ElectronApplicationMenuItem[] {
    const result: ElectronApplicationMenuItem[] = [];
    for (const section of sections) {
        if (section.length === 0) {
            continue;
        }
        if (result.length > 0) {
            result.push({ Type: 'separator' });
        }
        result.push(...section);
    }
    return result;
}

function sanitizeContextMenuLinkUrl(rawUrl: string | undefined): string | null {
    if (typeof rawUrl !== 'string' || CONTEXT_MENU_CONTROL_CHAR_PATTERN.test(rawUrl)) {
        return null;
    }
    const trimmed = rawUrl.trim();
    if (!trimmed) {
        return null;
    }
    try {
        const parsed = new URL(trimmed);
        const protocol = parsed.protocol.toLowerCase();
        if (protocol === 'https:' || protocol === 'http:') {
            return parsed.hostname.length > 0 ? trimmed : null;
        }
        if (protocol === 'mailto:') {
            return parsed.pathname.trim().length > 0 ? trimmed : null;
        }
        return null;
    } catch {
        return null;
    }
}
