import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ElectronUpdateHostAdapter } from '../adapters/electron-update-host-adapter.js';
import { KeychainAuthAdapter } from '../adapters/keychain-auth-adapter.js';
import { InMemoryDesktopStateStore } from '../contracts/electron-host.js';
import { DesktopAppShell, DesktopShortcutManager } from '../main/desktop-app-shell.js';
import { LocalAssetProtocolHandler } from '../main/local-asset-protocol.js';
import { DesktopDeepLinkRouter, DesktopNotificationManager } from '../main/notifications-and-deeplinks.js';
import { DesktopTrayController, PinnedDesktopWidgetsManager } from '../main/tray-and-pinned-widgets.js';
import {
    CreateDesktopShellHostConfig,
    DESKTOP_SHELL_CUSTOM_ELEMENT_TAG,
    SafeHasOwnProperty,
} from '../renderer/desktop-shell-host.js';
import {
    FakeApplicationMenuHost,
    FakeAutoUpdaterHost,
    FakeBrowserWindow,
    FakeBrowserWindowFactory,
    FakeElectronAppHost,
    FakeGlobalShortcutHost,
    FakeNotificationFactory,
    FakeProtocolHost,
    FakeSafeStorageHost,
    FakeScreenHost,
    FakeShellExternalHost,
    FakeTrayHost,
} from './test-fakes.js';
import type { ElectronBrowserWindowOptions } from '../contracts/electron-host.js';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '..', '..');
const repoRoot = resolve(pkgRoot, '..', '..');

function collectTextFiles(dirPath: string): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(dirPath)) {
        if (entry === 'node_modules' || entry === 'dist' || entry === '__artifacts__') {
            continue;
        }
        const full = join(dirPath, entry);
        const st = statSync(full);
        if (st.isDirectory()) {
            out.push(...collectTextFiles(full));
        } else if (/\.(ts|tsx|html|css|md|json)$/.test(entry)) {
            out.push(full);
        }
    }
    return out;
}

describe('DesktopAppShell orchestration, shortcuts, tear-offs & repository compliance', () => {
    it('boots full shell, handles Option+Space / Alt+Space quick summon, Dashboard tear-offs, and Explorer record routing', async () => {
        const appHost = new FakeElectronAppHost('darwin', '6.3.0-edge.2');
        const windowFactory = new FakeBrowserWindowFactory();
        const screenHost = new FakeScreenHost();
        const protocolHost = new FakeProtocolHost();
        const assetProtocol = new LocalAssetProtocolHandler();
        await assetProtocol.RegisterTextAsset('ui/tokens.css', ':root { --mj-bg-page: oklch(0.985 0.003 247); }');
        const shortcutHost = new FakeGlobalShortcutHost();
        const stateStore = new InMemoryDesktopStateStore();
        const safeStorage = new FakeSafeStorageHost(true);
        const autoUpdater = new FakeAutoUpdaterHost();
        const trayHost = new FakeTrayHost();
        const menuHost = new FakeApplicationMenuHost();
        const notificationFactory = new FakeNotificationFactory();
        const shellExternal = new FakeShellExternalHost();

        const authAdapter = new KeychainAuthAdapter({ SafeStorage: safeStorage, StateStore: stateStore });
        const notificationManager = new DesktopNotificationManager({
            NotificationFactory: notificationFactory,
            AppHost: appHost,
        });

        let shellRef: DesktopAppShell | null = null;
        const shortcutManager = new DesktopShortcutManager({
            GlobalShortcutHost: shortcutHost,
            Platform: 'darwin',
            OnQuickSummon: () => shellRef?.ToggleQuickSummon(true),
        });
        const deepLinkRouter = new DesktopDeepLinkRouter({
            AppHost: appHost,
            ShellExternalHost: shellExternal,
            OnRoute: (link) => shellRef?.HandleDeepLink(link),
        });
        const trayController = new DesktopTrayController({
            TrayHost: trayHost,
            WindowFactory: windowFactory,
            ScreenHost: screenHost,
            OnOpenMainShell: () => void shellRef?.EnsureMainWindow(),
            OnRecordOpenRequested: (req) => shellRef?.OpenRecord(req),
        });
        const pinnedWidgetsManager = new PinnedDesktopWidgetsManager({
            WindowFactory: windowFactory,
            ScreenHost: screenHost,
            StateStore: stateStore,
            OnRecordOpenRequested: (req) => shellRef?.OpenRecord(req),
        });
        const updateAdapter = new ElectronUpdateHostAdapter({
            AutoUpdater: autoUpdater,
            AppHost: appHost,
            StateStore: stateStore,
            WorkspaceStateProvider: {
                CaptureWorkspaceSnapshot: () => shellRef!.CaptureWorkspaceSnapshot(),
                RestoreWorkspaceSnapshot: (snap) => shellRef!.RestoreWorkspaceSnapshot(snap),
            },
        });

        const shell = new DesktopAppShell({
            AppHost: appHost,
            WindowFactory: windowFactory,
            ScreenHost: screenHost,
            ProtocolHost: protocolHost,
            AssetProtocol: assetProtocol,
            AuthAdapter: authAdapter,
            UpdateAdapter: updateAdapter,
            ShortcutManager: shortcutManager,
            NotificationManager: notificationManager,
            DeepLinkRouter: deepLinkRouter,
            TrayController: trayController,
            PinnedWidgetsManager: pinnedWidgetsManager,
            MenuHost: menuHost,
        });
        shellRef = shell;

        await shell.Start();
        expect(protocolHost.IsSchemeRegistered('app')).toBe(true);
        expect(shortcutManager.DisplayLabel).toBe('Option+Space');
        expect(shortcutManager.IsRegistered).toBe(true);
        expect(shell.MainWindow).toBeTruthy();
        expect(menuHost.GetApplicationMenuLabels()).toEqual([
            'MemberJunction',
            'File',
            'Edit',
            'View',
            'Window',
            'Help',
        ]);

        // Trigger Option+Space global shortcut -> creates & shows floating Quick Summon Chat + Voice window
        shortcutHost.Trigger('Alt+Space');
        await Promise.resolve();
        await Promise.resolve();
        expect(shell.QuickSummonWindow?.IsVisible()).toBe(true);
        expect(shell.CurrentNavigation.VoiceSessionActive).toBe(true);

        // Tear off a Card Grid Dashboard window (and verify duplicate tear-off focuses existing + hash route)
        const dashWin1 = await shell.TearOffDashboard('dash-revenue', { Title: 'Revenue Ops' });
        const dashWin2 = await shell.TearOffDashboard('dash-revenue');
        expect(dashWin1).toBe(dashWin2);
        expect(shell.OpenDashboardWindows.size).toBe(1);
        expect((dashWin1 as { LoadedUrls?: string[] }).LoadedUrls?.[0]).toContain('#/tearoff/dashboard/dash-revenue');

        // Deep link mj://app/northstar-ops routes cleanly
        await deepLinkRouter.HandleIncomingUrl('mj://app/northstar-ops');
        expect(shell.CurrentNavigation.Route).toBe('explorer');
        expect(shell.CurrentNavigation.AppSlug).toBe('northstar-ops');

        // Route RecordOpenRequested from Pinned Widget -> focuses main shell on Explorer record
        await shell.OpenRecord({
            entityName: 'MJ: Accounts',
            primaryKey: [{ fieldName: 'ID', value: 'ACC-901' }],
        });
        expect(shell.CurrentNavigation.Route).toBe('explorer');
        expect(shell.CurrentNavigation.EntityName).toBe('MJ: Accounts');
        expect(shell.CurrentNavigation.RecordKey).toBe('ID|ACC-901');

        // Deep link mj://chat/conv-55 navigates main window to Chat
        await deepLinkRouter.HandleIncomingUrl('mj://chat/conv-55');
        expect(shell.CurrentNavigation.Route).toBe('chat');
        expect(shell.CurrentNavigation.ChatConversationId).toBe('conv-55');

        // P2-2: mj://dashboard/:id?tearOff=true spawns a tear-off window without changing MainWindow's active route
        await deepLinkRouter.HandleIncomingUrl('mj://dashboard/ops-live?tearOff=true');
        expect(shell.OpenDashboardWindows.has('ops-live')).toBe(true);
        expect(shell.CurrentNavigation.Route).toBe('chat');
        expect(shell.CurrentNavigation.ChatConversationId).toBe('conv-55');

        // P2-2: mj://record/:entity/:id passes raw RecordKey without hardcoding fieldName: 'ID'
        await deepLinkRouter.HandleIncomingUrl('mj://record/CustomOrders/ORD-7788');
        expect(shell.CurrentNavigation.Route).toBe('explorer');
        expect(shell.CurrentNavigation.EntityName).toBe('CustomOrders');
        expect(shell.CurrentNavigation.RecordKey).toBe('ORD-7788');

        // Snapshot includes main window + torn-off dashboard
        const snap = shell.CaptureWorkspaceSnapshot();
        expect(snap.OpenWindows.some((w) => w.Kind === 'main')).toBe(true);
        expect(snap.OpenWindows.some((w) => w.Kind === 'dashboard' && w.DashboardId === 'dash-revenue')).toBe(true);

        shell.Dispose();
        expect(shortcutManager.IsRegistered).toBe(false);
    });

    it('provides SafeHasOwnProperty custom-element guard and <mj-desktop-app /> shell host config', () => {
        const nullProto = Object.create(null) as object;
        Reflect.set(nullProto, 'mjReady', true);
        expect(SafeHasOwnProperty(nullProto, 'mjReady')).toBe(true);
        expect(SafeHasOwnProperty(nullProto, 'missing')).toBe(false);
        expect(SafeHasOwnProperty(null, 'anything')).toBe(false);

        const hostCfg = CreateDesktopShellHostConfig({
            Platform: 'win32',
            ActiveRoute: 'dashboards',
            UpdateSnapshot: {
                status: 'ready-to-apply',
                currentVersion: '6.3.0-edge.2',
                targetVersion: '6.4.0',
                platform: 'desktop',
            },
        });
        expect(hostCfg.ElementTag).toBe(DESKTOP_SHELL_CUSTOM_ELEMENT_TAG);
        expect(hostCfg.QuickSummonShortcutLabel).toBe('Alt+Space');
        expect(hostCfg.TitlebarPill.Label).toBe('Update ready · Restart');
        expect(Object.isFrozen(hostCfg)).toBe(true);
    });

    it('enforces AC-DESK-6: zero any, zero lazy unknown, zero localStorage, zero hardcoded colors, and zero trademarks', () => {
        const srcFiles = [
            ...collectTextFiles(join(pkgRoot, 'src')),
            ...collectTextFiles(join(pkgRoot, 'renderer-app')),
        ];
        const nonTestTsFiles = srcFiles.filter((f) => f.endsWith('.ts') && !f.includes('__tests__'));

        for (const file of nonTestTsFiles) {
            const content = readFileSync(file, 'utf8');
            expect(content).not.toMatch(/:\s*any\b|\bas\s+any\b|<any>/);
            expect(content).not.toMatch(/\bas\s+unknown\b/);
            expect(content).not.toMatch(/\blocalStorage\b|\bsessionStorage\b/);
        }

        const previewHtml = readFileSync(join(pkgRoot, 'src', 'renderer', 'desktop-preview.html'), 'utf8');
        const styleMatch = /<style>([\s\S]*?)<\/style>/.exec(previewHtml);
        expect(styleMatch).toBeTruthy();
        const styleBlock = styleMatch?.[1] ?? '';
        expect(styleBlock).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
        expect(styleBlock).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/i);
        expect(styleBlock).toContain('-webkit-app-region: drag');
        expect(styleBlock).toContain('-webkit-app-region: no-drag');
        expect(previewHtml).toContain('tokens.css');
        expect(previewHtml).toContain('primitives.css');
        expect(previewHtml).toContain('Assistant · Ready');
        expect(previewHtml).toContain('<script src="./desktop-preview.js"></script>');
        expect(previewHtml).not.toMatch(/<script(?:\s[^>]*)?>[\s\S]+?<\/script>/);

        // Brand-neutrality check: ensure no internal product label lingers in desktop-preview.html
        const legacyInternalAgentLabel = Buffer.from('U2tpcCBBZ2VudA==', 'base64').toString('utf8');
        expect(previewHtml).not.toContain(legacyInternalAgentLabel);

        // Zero-trademark check across packages/DesktopApp and .mj/specs/one-contract-s2-desktop
        const encodedTrademarks = ['a2VuZG8=', 'dGVsZXJpaw==', 'dGFpbHdpbmQ=', 'c2hhZGNu', 'Y2hha3Jh', 'cmFkaXg=', 'YW50LWRlc2lnbg=='];
        const forbiddenTrademarkRegex = new RegExp(
            encodedTrademarks.map((b64) => Buffer.from(b64, 'base64').toString('utf8')).join('|'),
            'i'
        );
        const specDir = join(repoRoot, '.mj', 'specs', 'one-contract-s2-desktop');
        const allPackageAndSpecFiles = [...collectTextFiles(pkgRoot), ...collectTextFiles(specDir)];
        for (const file of allPackageAndSpecFiles) {
            const content = readFileSync(file, 'utf8');
            expect(content, `Trademark match in ${file}`).not.toMatch(forbiddenTrademarkRegex);
        }
    });

    it('coalesces concurrent EnsureMainWindow, TearOffDashboard, and ToggleQuickSummon calls and guards closed callbacks', async () => {
        const pendingLoads: Array<() => void> = [];
        class DeferredWindowFactory extends FakeBrowserWindowFactory {
            public override CreateWindow(options: ElectronBrowserWindowOptions): FakeBrowserWindow {
                const win = super.CreateWindow(options);
                win.LoadURL = (url: string) => {
                    win.LoadedUrls.push(url);
                    return new Promise<void>((resolve) => {
                        pendingLoads.push(resolve);
                    });
                };
                return win;
            }
        }

        const appHost = new FakeElectronAppHost('darwin', '6.3.0-edge.6');
        const windowFactory = new DeferredWindowFactory();
        const shell = new DesktopAppShell({
            AppHost: appHost,
            WindowFactory: windowFactory,
            ScreenHost: new FakeScreenHost(),
            ProtocolHost: new FakeProtocolHost(),
            AssetProtocol: new LocalAssetProtocolHandler(),
        });

        // Concurrent EnsureMainWindow calls must create only a single main window.
        const mainP1 = shell.EnsureMainWindow();
        const mainP2 = shell.EnsureMainWindow();
        expect(windowFactory.CreatedWindows).toHaveLength(1);
        pendingLoads.shift()!();
        const [main1, main2] = await Promise.all([mainP1, mainP2]);
        expect(main1).toBe(main2);
        expect(shell.MainWindow).toBe(main1);

        // Concurrent TearOffDashboard calls for the same dashboardId must coalesce.
        const dashP1 = shell.TearOffDashboard('dash-concurrent');
        const dashP2 = shell.TearOffDashboard('dash-concurrent');
        expect(windowFactory.CreatedWindows).toHaveLength(2);
        pendingLoads.shift()!();
        const [dash1, dash2] = await Promise.all([dashP1, dashP2]);
        expect(dash1).toBe(dash2);
        expect(shell.OpenDashboardWindows.size).toBe(1);

        // Concurrent ToggleQuickSummon calls must create only a single quick-summon window.
        const qsP1 = shell.ToggleQuickSummon(true);
        const qsP2 = shell.ToggleQuickSummon(true);
        expect(windowFactory.CreatedWindows).toHaveLength(3);
        pendingLoads.shift()!();
        const [qs1, qs2] = await Promise.all([qsP1, qsP2]);
        expect(qs1).toBe(qs2);
        expect(shell.QuickSummonWindow).toBe(qs1);

        // Closing a stale window after a replacement main window is active must not null MainWindow.
        main1.Destroy();
        expect(shell.MainWindow).toBeNull();
        const mainP3 = shell.EnsureMainWindow();
        pendingLoads.shift()!();
        const main3 = await mainP3;
        expect(shell.MainWindow).toBe(main3);
        (main1 as FakeBrowserWindow).Emit('closed');
        expect(shell.MainWindow).toBe(main3);

        shell.Dispose();
    });

    it('destroys in-flight windows that finish LoadURL after Dispose() instead of showing or retaining them', async () => {
        const pendingLoads: Array<() => void> = [];
        class DeferredWindowFactory extends FakeBrowserWindowFactory {
            public override CreateWindow(options: ElectronBrowserWindowOptions): FakeBrowserWindow {
                const win = super.CreateWindow(options);
                win.LoadURL = (url: string) => {
                    win.LoadedUrls.push(url);
                    return new Promise<void>((resolve) => {
                        pendingLoads.push(resolve);
                    });
                };
                return win;
            }
        }

        const appHost = new FakeElectronAppHost('darwin', '6.3.0-edge.6');
        const windowFactory = new DeferredWindowFactory();
        const shell = new DesktopAppShell({
            AppHost: appHost,
            WindowFactory: windowFactory,
            ScreenHost: new FakeScreenHost(),
            ProtocolHost: new FakeProtocolHost(),
            AssetProtocol: new LocalAssetProtocolHandler(),
        });

        const mainP = shell.EnsureMainWindow();
        const dashP = shell.TearOffDashboard('dash-dispose-race');
        const qsP = shell.ToggleQuickSummon(true);
        expect(windowFactory.CreatedWindows).toHaveLength(3);

        // Dispose while all three LoadURL calls are still in flight.
        shell.Dispose();

        // Resolve all LoadURL promises after Dispose().
        while (pendingLoads.length > 0) {
            pendingLoads.shift()!();
        }
        await Promise.all([mainP, dashP, qsP]);

        expect(shell.MainWindow).toBeNull();
        expect(shell.QuickSummonWindow).toBeNull();
        expect(shell.OpenDashboardWindows.size).toBe(0);
        for (const win of windowFactory.CreatedWindows) {
            expect(win.IsDestroyed()).toBe(true);
            expect(win.IsVisible()).toBe(false);
        }
    });
});
