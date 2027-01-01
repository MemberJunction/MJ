import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ElectronUpdateHostAdapter } from '../adapters/electron-update-host-adapter.js';
import { KeychainAuthAdapter } from '../adapters/keychain-auth-adapter.js';
import {
    InMemoryDesktopStateStore,
    type ElectronApplicationMenuItem,
    type ElectronBrowserWindowOptions,
    type ElectronTitleBarOverlayOptions,
} from '../contracts/electron-host.js';
import { DesktopAppShell, DesktopShortcutManager } from '../main/desktop-app-shell.js';
import { LocalAssetProtocolHandler } from '../main/local-asset-protocol.js';
import { DesktopDeepLinkRouter, DesktopNotificationManager } from '../main/notifications-and-deeplinks.js';
import { DesktopTrayController, PinnedDesktopWidgetsManager } from '../main/tray-and-pinned-widgets.js';
import { ComputeWorkspacePartitionId, WorkspaceRegistry, type SavedWorkspaceEntry } from '../main/workspace-registry.js';
import {
    DESKTOP_IPC_CHANNELS,
    DesktopSecurityError,
    PRELOAD_ALLOWED_ORIGINS_ARG_PREFIX,
} from '../preload/desktop-preload-bridge.js';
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

function findMenuItemById(
    items: readonly ElectronApplicationMenuItem[],
    id: string
): ElectronApplicationMenuItem | undefined {
    for (const item of items) {
        if (item.Id === id) {
            return item;
        }
        if (item.Submenu) {
            const nested = findMenuItemById(item.Submenu, id);
            if (nested) {
                return nested;
            }
        }
    }
    return undefined;
}

class OverlayTrackingBrowserWindow extends FakeBrowserWindow {
    public readonly OverlayCalls: ElectronTitleBarOverlayOptions[] = [];
    public readonly ButtonVisibilityCalls: boolean[] = [];

    public SetTitleBarOverlay(overlay: ElectronTitleBarOverlayOptions): void {
        this.OverlayCalls.push(overlay);
    }

    public SetWindowButtonVisibility(visible: boolean): void {
        this.ButtonVisibilityCalls.push(visible);
    }
}

class OverlayTrackingWindowFactory extends FakeBrowserWindowFactory {
    public readonly TrackedWindows: OverlayTrackingBrowserWindow[] = [];
    private trackedNextId = 1;

    public override CreateWindow(options: ElectronBrowserWindowOptions): OverlayTrackingBrowserWindow {
        const win = new OverlayTrackingBrowserWindow(this.trackedNextId++, options);
        this.CreatedWindows.push(win);
        this.TrackedWindows.push(win);
        return win;
    }
}

afterEach(() => {
    vi.useRealTimers();
});

/** Window factory whose page loads settle only when a test resolves or rejects them. */
class ControlledLoadWindowFactory extends FakeBrowserWindowFactory {
    public readonly Loads: Array<{ Window: FakeBrowserWindow; Resolve: () => void; Reject: (error: Error) => void }> = [];

    public override CreateWindow(options: ElectronBrowserWindowOptions): FakeBrowserWindow {
        const win = super.CreateWindow(options);
        win.LoadURL = (url: string) => {
            win.LoadedUrls.push(url);
            return new Promise<void>((resolveLoad, rejectLoad) => {
                this.Loads.push({ Window: win, Resolve: resolveLoad, Reject: rejectLoad });
            });
        };
        return win;
    }

    /** Waits until `count` loads have started, and returns the last of them. */
    public async WaitForLoad(count: number): Promise<{ Window: FakeBrowserWindow; Resolve: () => void; Reject: (error: Error) => void }> {
        await vi.waitFor(() => expect(this.Loads.length).toBeGreaterThanOrEqual(count));
        return this.Loads[count - 1]!;
    }
}

async function createTwoWorkspaceShell(): Promise<{
    Shell: DesktopAppShell;
    Factory: ControlledLoadWindowFactory;
    WorkspaceA: SavedWorkspaceEntry;
    WorkspaceB: SavedWorkspaceEntry;
}> {
    const registry = new WorkspaceRegistry({ StateStore: new InMemoryDesktopStateStore() });
    const workspaceA = await registry.Upsert({ Name: 'Workspace A', ExplorerUrl: 'https://ws-a.example.com', SetActive: true });
    const workspaceB = await registry.Upsert({ Name: 'Workspace B', ExplorerUrl: 'https://ws-b.example.com', SetActive: false });
    const factory = new ControlledLoadWindowFactory();
    const shell = new DesktopAppShell({
        AppHost: new FakeElectronAppHost('darwin', '6.3.0'),
        WindowFactory: factory,
        ScreenHost: new FakeScreenHost(),
        ProtocolHost: new FakeProtocolHost(),
        AssetProtocol: new LocalAssetProtocolHandler(),
        WorkspaceRegistry: registry,
    });
    return { Shell: shell, Factory: factory, WorkspaceA: workspaceA, WorkspaceB: workspaceB };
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

    it('handles Explorer Handshake() cancellation vs 1500ms fallback titlebar timeout and platform chrome', async () => {
        vi.useFakeTimers();
        const stateStore = new InMemoryDesktopStateStore();
        const registry = new WorkspaceRegistry({ StateStore: stateStore });
        const ws = await registry.Upsert({
            Name: 'Acme Explorer',
            ExplorerUrl: 'https://explorer.acme.example',
            SetActive: true,
        });

        // 1. Windows/Linux connected Explorer without Handshake -> triggers 1500ms fallback titlebar
        const winAppHost = new FakeElectronAppHost('win32', '6.3.0');
        const winFactory = new OverlayTrackingWindowFactory();
        const fallbackEvents: string[] = [];
        const winShell = new DesktopAppShell({
            AppHost: winAppHost,
            WindowFactory: winFactory,
            ScreenHost: new FakeScreenHost(),
            ProtocolHost: new FakeProtocolHost(),
            AssetProtocol: new LocalAssetProtocolHandler(),
            WorkspaceRegistry: registry,
            OnHandshakeTimeoutFallback: (_win, activeWs) => {
                fallbackEvents.push(activeWs?.Id ?? 'none');
            },
        });

        await winShell.Start();
        const mainWin = winFactory.TrackedWindows[0]!;
        expect(mainWin.Options.Partition).toBe(ws.PartitionId);
        expect(mainWin.Options.WebPreferences.AdditionalArguments).toEqual([
            `${PRELOAD_ALLOWED_ORIGINS_ARG_PREFIX}https://explorer.acme.example`,
        ]);
        expect(mainWin.Options.TitleBarOverlay).toMatchObject({
            height: DesktopAppShell.DEFAULT_OVERLAY_TITLEBAR_HEIGHT_PX,
        });
        expect(winShell.HandshakeReceived).toBe(false);
        expect(winShell.HasFallbackTitlebar).toBe(false);

        vi.advanceTimersByTime(DesktopAppShell.HANDSHAKE_FALLBACK_TIMEOUT_MS - 1);
        expect(winShell.HasFallbackTitlebar).toBe(false);

        vi.advanceTimersByTime(1);
        expect(winShell.HasFallbackTitlebar).toBe(true);
        expect(mainWin.OverlayCalls).toHaveLength(1);
        expect(fallbackEvents).toEqual([ws.Id]);

        // SetTitleBarOverlayTheme updates main + secondary (60px) and preserves tear-off height (40px) on win32 (M2)
        expect(await winShell.TearOffUrl('/app/crm/accounts?tab=overview', 'Accounts')).toBe(true);
        const tearOffWin = winFactory.TrackedWindows[1]!;
        expect(tearOffWin.Options.Partition).toBe(ws.PartitionId);
        expect(tearOffWin.Options.TitleBarOverlay).toMatchObject({
            height: DesktopAppShell.TEAR_OFF_OVERLAY_TITLEBAR_HEIGHT_PX,
        });
        expect(tearOffWin.LoadedUrls[0]).toBe('https://explorer.acme.example/app/crm/accounts?tab=overview&mjWindowMode=tearoff');
        const secondaryWin = (await winShell.OpenAdditionalWindow()) as OverlayTrackingBrowserWindow;
        expect(winShell.SetTitleBarOverlayTheme({ Color: '#111827', SymbolColor: '#f8fafc', Height: 60 }, mainWin.Id)).toBe(true);
        expect(mainWin.OverlayCalls.at(-1)).toEqual({ color: '#111827', symbolColor: '#f8fafc', height: 60 });
        expect(secondaryWin.OverlayCalls.at(-1)).toEqual({ color: '#111827', symbolColor: '#f8fafc', height: 60 });
        expect(tearOffWin.OverlayCalls.at(-1)).toEqual({
            color: '#111827',
            symbolColor: '#f8fafc',
            height: DesktopAppShell.TEAR_OFF_OVERLAY_TITLEBAR_HEIGHT_PX,
        });

        // MEDIUM-1: A tear-off window sending Height: 40 must NOT shrink MainWindow or future secondary windows below 60px
        expect(
            winShell.SetTitleBarOverlayTheme({ Color: '#0f172a', SymbolColor: '#e2e8f0', Height: 40 }, tearOffWin.Id)
        ).toBe(true);
        expect(mainWin.OverlayCalls.at(-1)).toEqual({ color: '#0f172a', symbolColor: '#e2e8f0', height: 60 });
        expect(secondaryWin.OverlayCalls.at(-1)).toEqual({ color: '#0f172a', symbolColor: '#e2e8f0', height: 60 });
        expect(tearOffWin.OverlayCalls.at(-1)).toEqual({
            color: '#0f172a',
            symbolColor: '#e2e8f0',
            height: DesktopAppShell.TEAR_OFF_OVERLAY_TITLEBAR_HEIGHT_PX,
        });
        const futureSecondaryWin = (await winShell.OpenAdditionalWindow()) as OverlayTrackingBrowserWindow;
        expect(futureSecondaryWin.Options.TitleBarOverlay).toEqual({
            color: '#0f172a',
            symbolColor: '#e2e8f0',
            height: 60,
        });
        winShell.Dispose();

        // 2. macOS connected Explorer WITH timely Handshake() -> cancels fallback timer cleanly & returns full M3 fields
        const macFactory = new OverlayTrackingWindowFactory();
        const macFallbacks: string[] = [];
        const macShell = new DesktopAppShell({
            AppHost: new FakeElectronAppHost('darwin', '6.3.0'),
            WindowFactory: macFactory,
            ScreenHost: new FakeScreenHost(),
            ProtocolHost: new FakeProtocolHost(),
            AssetProtocol: new LocalAssetProtocolHandler(),
            WorkspaceRegistry: registry,
            OnHandshakeTimeoutFallback: () => macFallbacks.push('triggered'),
        });

        await macShell.Start();
        const macWin = macFactory.TrackedWindows[0]!;
        expect(macWin.Options.TitleBarStyle).toBe('hiddenInset');
        expect(macWin.Options.TrafficLightPosition).toEqual(DesktopAppShell.MACOS_EXPLORER_TRAFFIC_LIGHT_POSITION);

        // macOS tear-off centers traffic lights in 40px tear-off header (M2)
        expect(await macShell.TearOffUrl('/app/crm/accounts', 'Accounts')).toBe(true);
        const macTearOffWin = macFactory.TrackedWindows[1]!;
        expect(macTearOffWin.Options.TrafficLightPosition).toEqual(DesktopAppShell.MACOS_TEAR_OFF_TRAFFIC_LIGHT_POSITION);
        expect(macTearOffWin.Options.TrafficLightPosition).toEqual({ X: 14, Y: 13 });

        const handshakeResp = macShell.RecordHandshake({ ExplorerVersion: '6.3.0' });
        expect(handshakeResp).toMatchObject({
            Accepted: true,
            DesktopVersion: '6.3.0',
            Platform: 'darwin',
            WorkspaceId: ws.Id,
            WorkspaceName: ws.Name,
            ExplorerUrl: ws.ExplorerUrl,
            SupportsTitleBarOverlay: false,
            SupportsTearOffUrl: true,
            TitleBarOverlayEnabled: false,
        });
        expect(typeof handshakeResp.HandshakeAt).toBe('string');
        expect(macShell.HandshakeReceived).toBe(true);

        vi.advanceTimersByTime(DesktopAppShell.HANDSHAKE_FALLBACK_TIMEOUT_MS * 3);
        expect(macShell.HasFallbackTitlebar).toBe(false);
        expect(macFallbacks).toHaveLength(0);
        expect(macShell.SetTitleBarOverlayTheme({ Color: '#ffffff', SymbolColor: '#111111' })).toBe(false);
        macShell.Dispose();
    });

    it('supports TearOffUrl same-partition sharing & traversal rejection, clamped bounds restore, workspace switch/remove, menu actions, and mj://open deep links', async () => {
        const stateStore = new InMemoryDesktopStateStore();
        const registry = new WorkspaceRegistry({ StateStore: stateStore });
        const wsA = await registry.Upsert({
            Name: 'Workspace A',
            ExplorerUrl: 'https://ws-a.example.com',
            WindowBounds: { X: 9000, Y: 9000, Width: 1200, Height: 800 }, // Off-screen (disconnected external monitor)
            SetActive: true,
        });
        const wsB = await registry.Upsert({
            Name: 'Workspace B',
            ExplorerUrl: 'https://ws-b.example.com',
            SetActive: false,
        });

        const clearedPartitions: string[] = [];
        const clearedKeychains: string[] = [];
        const workspaceChanges: Array<string | null> = [];
        const windowFactory = new OverlayTrackingWindowFactory();
        const menuHost = new FakeApplicationMenuHost();
        const appHost = new FakeElectronAppHost('darwin', '6.3.0');
        const screenHost = new FakeScreenHost([
            {
                Id: 'primary-1',
                Bounds: { X: 0, Y: 0, Width: 1920, Height: 1080 },
                WorkArea: { X: 0, Y: 25, Width: 1920, Height: 1055 },
                ScaleFactor: 2,
            },
        ]);

        let shellRef: DesktopAppShell | null = null;
        const deepLinkRouter = new DesktopDeepLinkRouter({
            AppHost: appHost,
            OnRoute: (link) => shellRef?.HandleDeepLink(link),
        });

        const shell = new DesktopAppShell({
            AppHost: appHost,
            WindowFactory: windowFactory,
            ScreenHost: screenHost,
            ProtocolHost: new FakeProtocolHost(),
            AssetProtocol: new LocalAssetProtocolHandler(),
            DeepLinkRouter: deepLinkRouter,
            MenuHost: menuHost,
            WorkspaceRegistry: registry,
            OnWorkspaceChanged: (ws) => workspaceChanges.push(ws?.Id ?? null),
            OnClearPartitionStorage: (partitionId) => {
                clearedPartitions.push(partitionId);
            },
            OnClearKeychainForPartition: (partitionId) => {
                clearedKeychains.push(partitionId);
            },
        });
        shellRef = shell;

        await shell.Start();
        const winA = windowFactory.TrackedWindows[0]!;
        // Off-screen saved bounds were clamped back onto the primary display work area
        expect(winA.Options.X).toBeGreaterThanOrEqual(0);
        expect(winA.Options.X!).toBeLessThan(1920);
        expect(winA.Options.Y).toBeGreaterThanOrEqual(25);
        expect(winA.Options.Y!).toBeLessThan(1080);

        // Bounds persist on move/resize
        winA.SetBounds({ X: 120, Y: 90, Width: 1320, Height: 840 });
        await Promise.resolve();
        expect(registry.GetById(wsA.Id)?.WindowBounds).toMatchObject({ X: 120, Y: 90, Width: 1320, Height: 840 });

        // TearOffUrl shares active partition & deduplicates existing tear-off
        expect(await shell.TearOffUrl('/records/Accounts/42', 'Account 42')).toBe(true);
        expect(await shell.TearOffUrl('/records/Accounts/42')).toBe(true);
        expect(shell.OpenTearOffUrlWindows.size).toBe(1);
        const tearOffWin = shell.OpenTearOffUrlWindows.get('/records/Accounts/42')!;
        expect((tearOffWin as FakeBrowserWindow).Options.Partition).toBe(ComputeWorkspacePartitionId('https://ws-a.example.com'));
        expect((tearOffWin as FakeBrowserWindow).LoadedUrls[0]).toBe(
            'https://ws-a.example.com/records/Accounts/42?mjWindowMode=tearoff'
        );

        // TearOffUrl rejects traversal & external/scheme injection
        await expect(shell.TearOffUrl('/../etc/passwd')).rejects.toThrow(DesktopSecurityError);
        await expect(shell.TearOffUrl('//evil.example.com/phish')).rejects.toThrow(DesktopSecurityError);
        await expect(shell.TearOffUrl('https://evil.example.com/phish')).rejects.toThrow(DesktopSecurityError);
        await expect(shell.TearOffUrl('javascript:alert(1)')).rejects.toThrow(DesktopSecurityError);

        // Native menu callbacks dispatch ShellMenuAction over IPC to MainWindow
        findMenuItemById(menuHost.InstalledTemplate, 'file-close-tab')?.OnClick?.();
        findMenuItemById(menuHost.InstalledTemplate, 'file-reopen-tab')?.OnClick?.();
        findMenuItemById(menuHost.InstalledTemplate, 'view-omnibar')?.OnClick?.();
        findMenuItemById(menuHost.InstalledTemplate, 'view-nav-back')?.OnClick?.();
        findMenuItemById(menuHost.InstalledTemplate, 'view-nav-forward')?.OnClick?.();
        findMenuItemById(menuHost.InstalledTemplate, 'window-tearoff-tab')?.OnClick?.();
        const menuActions = winA.SentMessages.filter((m) => m.Channel === DESKTOP_IPC_CHANNELS.ShellMenuAction).map(
            (m) => m.Payload
        );
        expect(menuActions).toEqual([
            'close-tab',
            'reopen-tab',
            'omnibar',
            'back',
            'forward',
            'tear-off-active-tab',
        ]);

        // mj://open/... deep link delivers validated WebPath on ShellNavigateEvent without reloading
        const handledOpen = await deepLinkRouter.HandleIncomingUrl('mj://open/app/crm/contacts?view=grid');
        expect(handledOpen).toBe(true);
        expect(shell.CurrentNavigation).toMatchObject({
            Route: 'explorer',
            WebPath: '/app/crm/contacts?view=grid',
        });
        const navMsgs = winA.SentMessages.filter((m) => m.Channel === DESKTOP_IPC_CHANNELS.ShellNavigateEvent);
        expect(navMsgs.at(-1)?.Payload).toMatchObject({
            Route: 'explorer',
            WebPath: '/app/crm/contacts?view=grid',
        });

        // H5: TearOffDashboard routes via TearOffUrl when connected to a remote Explorer workspace
        const tornDashWin = (await shell.TearOffDashboard('dash-exec', { Title: 'Exec Board' })) as FakeBrowserWindow;
        expect(tornDashWin.LoadedUrls[0]).toBe(
            'https://ws-a.example.com/resource/dashboard/dash-exec?mjWindowMode=tearoff'
        );
        expect(tornDashWin.Options.Partition).toBe(wsA.PartitionId);
        expect(shell.OpenTearOffUrlWindows.has('/resource/dashboard/dash-exec')).toBe(true);

        // H5: Secondary windows are also closed on workspace switch
        const secondaryWinA = await shell.OpenAdditionalWindow();
        expect(shell.SecondaryWindows.size).toBe(1);

        // SwitchWorkspace to workspace B closes wsA tear-off + secondary windows & rebinds partition/origin
        expect(await shell.SwitchWorkspace(wsB.Id)).toBe(true);
        expect(shell.ActiveWorkspaceId).toBe(wsB.Id);
        expect(shell.ActiveWorkspaceOrigin).toBe('https://ws-b.example.com');
        expect(shell.OpenTearOffUrlWindows.size).toBe(0);
        expect(shell.SecondaryWindows.size).toBe(0);
        expect(tearOffWin.IsDestroyed()).toBe(true);
        expect(tornDashWin.IsDestroyed()).toBe(true);
        expect(secondaryWinA.IsDestroyed()).toBe(true);
        const winB = shell.MainWindow as FakeBrowserWindow;
        expect(winB.Options.Partition).toBe(wsB.PartitionId);
        expect(winB.Options.WebPreferences.AdditionalArguments).toEqual([
            `${PRELOAD_ALLOWED_ORIGINS_ARG_PREFIX}https://ws-b.example.com`,
        ]);

        // ListWorkspaces marks wsB active
        const listed = shell.ListWorkspaces();
        expect(listed).toHaveLength(2);
        expect(listed.find((item) => item.Id === wsB.Id)?.IsActive).toBe(true);
        expect(listed.find((item) => item.Id === wsA.Id)?.IsActive).toBe(false);

        // C2: RemoveWorkspace clears BOTH partition storage and scoped keychain, then falls back to wsA
        expect(await shell.RemoveWorkspace(wsB.Id)).toBe(true);
        expect(clearedPartitions).toEqual([wsB.PartitionId]);
        expect(clearedKeychains).toEqual([wsB.PartitionId]);
        expect(shell.ActiveWorkspaceId).toBe(wsA.Id);
        expect(workspaceChanges).toContain(wsB.Id);
        expect(workspaceChanges).toContain(wsA.Id);

        // H5: ManageWorkspaces opens local workspace manager route and closes secondary windows
        const secondaryBeforeManage = await shell.OpenAdditionalWindow();
        expect(await shell.ManageWorkspaces()).toBe(true);
        expect(shell.ActiveWorkspaceId).toBeNull();
        expect(shell.SecondaryWindows.size).toBe(0);
        expect(secondaryBeforeManage.IsDestroyed()).toBe(true);
        expect((shell.MainWindow as FakeBrowserWindow).LoadedUrls.at(-1)).toBe(
            'app://mj-shell/index.html#/workspaces?mode=manage'
        );

        shell.Dispose();
    });
});

describe('DesktopAppShell windows whose page is still loading', () => {
    it('gives a caller that waited for a replaced main window the window of the new workspace', async () => {
        const { Shell: shell, Factory: factory, WorkspaceB: workspaceB } = await createTwoWorkspaceShell();
        const waiting = shell.EnsureMainWindow();
        const loadA = await factory.WaitForLoad(1);
        const switched = shell.ConnectToWorkspace(workspaceB);
        const loadB = await factory.WaitForLoad(2);

        loadA.Reject(new Error("ERR_FAILED (-2) loading 'https://ws-a.example.com/'"));
        loadB.Resolve();
        const [win] = await Promise.all([waiting, switched]);

        expect(win).toBe(loadB.Window);
        expect(shell.MainWindow).toBe(loadB.Window);
        expect(loadA.Window.IsDestroyed()).toBe(true);
        expect(loadA.Window.IsVisible()).toBe(false);
        shell.Dispose();
    });

    it('starts with its window open when the connected Explorer cannot be reached', async () => {
        const { Shell: shell, Factory: factory } = await createTwoWorkspaceShell();
        const started = shell.Start();
        (await factory.WaitForLoad(1)).Reject(new Error("ERR_CONNECTION_REFUSED (-102) loading 'https://ws-a.example.com/'"));
        await started;

        expect(shell.MainWindow).toBe(factory.Loads[0]!.Window);
        expect(factory.Loads[0]!.Window.IsVisible()).toBe(true);
        shell.Dispose();
    });

    it('hands out the main window only after its workspace has reloaded', async () => {
        const { Shell: shell, Factory: factory, WorkspaceA: workspaceA } = await createTwoWorkspaceShell();
        const opened = shell.EnsureMainWindow();
        (await factory.WaitForLoad(1)).Resolve();
        await opened;

        const reconnected = shell.ConnectToWorkspace(workspaceA);
        const reload = await factory.WaitForLoad(2);
        const order: string[] = [];
        const waiting = shell.EnsureMainWindow().then(() => order.push('window handed out'));
        await new Promise((resolveTurn) => setTimeout(resolveTurn, 0));
        order.push('page loaded');
        reload.Resolve();
        await Promise.all([reconnected, waiting]);

        expect(order).toEqual(['page loaded', 'window handed out']);
        shell.Dispose();
    });

    it('closes an additional window that is still loading when the workspace changes', async () => {
        const { Shell: shell, Factory: factory, WorkspaceB: workspaceB } = await createTwoWorkspaceShell();
        const additional = shell.OpenAdditionalWindow();
        const loadA = await factory.WaitForLoad(1);
        const switched = shell.ConnectToWorkspace(workspaceB);
        (await factory.WaitForLoad(2)).Resolve();
        await switched;
        loadA.Resolve();
        await additional;

        expect(loadA.Window.IsDestroyed()).toBe(true);
        expect(loadA.Window.IsVisible()).toBe(false);
        expect(shell.SecondaryWindows.size).toBe(0);
        shell.Dispose();
    });

    it('reports a torn-off tab as not opened when the shell closes while it loads', async () => {
        const { Shell: shell, Factory: factory } = await createTwoWorkspaceShell();
        const opened = shell.TearOffUrl('/records/Accounts/42');
        const load = await factory.WaitForLoad(1);
        shell.Dispose();
        load.Resolve();

        expect(await opened).toBe(false);
        expect(load.Window.IsVisible()).toBe(false);
    });

    it('does not register shortcuts after the shell was disposed', async () => {
        const factory = new ControlledLoadWindowFactory();
        const register = vi.fn();
        const shell = new DesktopAppShell({
            AppHost: new FakeElectronAppHost('darwin', '6.3.0'),
            WindowFactory: factory,
            ScreenHost: new FakeScreenHost(),
            ProtocolHost: new FakeProtocolHost(),
            AssetProtocol: new LocalAssetProtocolHandler(),
            ShortcutManager: { Register: register, Dispose: vi.fn() } as Partial<DesktopShortcutManager> as DesktopShortcutManager,
        });
        const start = shell.Start().catch(() => undefined);
        const load = await factory.WaitForLoad(1);
        shell.Dispose();
        load.Resolve();
        await start;
        expect(register).not.toHaveBeenCalled();
    });

    /** A shell without a workspace: its main window loads the bundled page. */
    function createBundledShell(): { Shell: DesktopAppShell; Factory: ControlledLoadWindowFactory } {
        const factory = new ControlledLoadWindowFactory();
        const shell = new DesktopAppShell({
            AppHost: new FakeElectronAppHost('darwin', '6.3.0'),
            WindowFactory: factory,
            ScreenHost: new FakeScreenHost(),
            ProtocolHost: new FakeProtocolHost(),
            AssetProtocol: new LocalAssetProtocolHandler(),
        });
        return { Shell: shell, Factory: factory };
    }

    it('keeps the main window and reports the failure when its bundled page does not load', async () => {
        const { Shell: shell, Factory: factory } = createBundledShell();
        const opened = shell.EnsureMainWindow();
        (await factory.WaitForLoad(1)).Reject(new Error("ERR_FILE_NOT_FOUND (-6) loading 'app://mj-shell/index.html'"));

        await expect(opened).rejects.toThrow('ERR_FILE_NOT_FOUND');
        expect(factory.Loads[0]!.Window.IsDestroyed()).toBe(false);
        expect(shell.MainWindow).toBe(factory.Loads[0]!.Window);
        shell.Dispose();
    });

    it('does not treat a load that another navigation replaced as a failure', async () => {
        const { Shell: shell, Factory: factory } = createBundledShell();
        const aborted = Object.assign(new Error("ERR_ABORTED (-3) loading 'app://mj-shell/index.html'"), { code: 'ERR_ABORTED', errno: -3 });
        const opened = shell.EnsureMainWindow();
        (await factory.WaitForLoad(1)).Reject(aborted);
        expect(await opened).toBe(factory.Loads[0]!.Window);

        const additional = shell.OpenAdditionalWindow();
        (await factory.WaitForLoad(2)).Reject(aborted);
        expect(await additional).toBe(factory.Loads[1]!.Window);
        expect(factory.Loads[1]!.Window.IsDestroyed()).toBe(false);
        shell.Dispose();
    });

    it('keeps an additional window and reports the failure when its bundled page does not load', async () => {
        const { Shell: shell, Factory: factory } = createBundledShell();
        const additional = shell.OpenAdditionalWindow();
        (await factory.WaitForLoad(1)).Reject(new Error("ERR_FILE_NOT_FOUND (-6) loading 'app://mj-shell/index.html'"));

        await expect(additional).rejects.toThrow('ERR_FILE_NOT_FOUND');
        expect(factory.Loads[0]!.Window.IsDestroyed()).toBe(false);
        expect(shell.SecondaryWindows.size).toBe(1);
        shell.Dispose();
        expect(factory.Loads[0]!.Window.IsDestroyed()).toBe(true);
    });

    it('hides main window to tray on close (Decision A3), shows one-time Windows notice, supports --launch-hidden & Launch-at-Login, and wakes directly to /app/inbox?notification=<id>', async () => {
        const appHost = new FakeElectronAppHost('win32', '6.3.0-edge.8');
        const factory = new FakeBrowserWindowFactory();
        const screenHost = new FakeScreenHost();
        const trayHost = new FakeTrayHost();
        const notifFactory = new FakeNotificationFactory();
        const stateStore = new InMemoryDesktopStateStore();
        const notificationManager = new DesktopNotificationManager({
            NotificationFactory: notifFactory,
            AppHost: appHost,
        });
        const trayController = new DesktopTrayController({
            TrayHost: trayHost,
            WindowFactory: factory,
            ScreenHost: screenHost,
            Platform: 'win32',
            AppName: 'MemberJunction',
        });

        const shell = new DesktopAppShell({
            AppHost: appHost,
            WindowFactory: factory,
            ScreenHost: screenHost,
            ProtocolHost: new FakeProtocolHost(),
            AssetProtocol: new LocalAssetProtocolHandler(),
            NotificationManager: notificationManager,
            TrayController: trayController,
            StateStore: stateStore,
            KeepRunningInBackground: true,
            LaunchHidden: true,
        });

        await shell.Start();
        const mainWin = shell.MainWindow as FakeBrowserWindow;
        expect(mainWin).not.toBeNull();
        // Launched hidden in background resident mode (--launch-hidden)
        expect(mainWin.IsVisible()).toBe(false);

        // Waking via OpenInbox(undefined, notificationId) restores/shows/focuses and routes directly to /app/inbox?notification=<id>
        mainWin.Minimize();
        await shell.OpenInbox(undefined, 'notif-abc-123');
        expect(mainWin.IsMinimized()).toBe(false);
        expect(mainWin.IsVisible()).toBe(true);
        expect(appHost.FocusCalls).toBeGreaterThanOrEqual(1);
        expect(shell.CurrentNavigation.WebPath).toBe('/app/inbox?notification=notif-abc-123');

        // Closing main window hides to tray instead of destroying & emits one-time Windows notice
        mainWin.Close();
        expect(mainWin.IsDestroyed()).toBe(false);
        expect(mainWin.IsVisible()).toBe(false);
        expect(notifFactory.Created).toHaveLength(1);
        expect(notifFactory.Created[0]?.Options.Title).toContain('running in the background');

        // Second hide does NOT repeat the one-time Windows notice
        await shell.EnsureMainWindow();
        mainWin.Close();
        expect(notifFactory.Created).toHaveLength(1);

        // Launch-at-Login toggles OS login item with --launch-hidden arg
        const updated = await shell.SetResidentSettings({ LaunchAtLogin: true });
        expect(updated.LaunchAtLogin).toBe(true);
        expect(appHost.LoginItemSettings).toEqual({
            OpenAtLogin: true,
            OpenAsHidden: true,
            Args: ['--launch-hidden'],
        });

        // Windows taskbar overlay badge updates
        shell.UpdateTaskbarBadge(7);
        expect(mainWin.OverlayBadgeCount).toBe(7);

        // Explicit QuitApp allows close and calls appHost.Quit()
        shell.QuitApp();
        expect(shell.IsQuitting).toBe(true);
        expect(appHost.QuitCount).toBe(1);
        mainWin.Close();
        expect(mainWin.IsDestroyed()).toBe(true);

        shell.Dispose();
    });

    it('never traps auto-updater QuitAndInstall, honors session-end, detects macOS WasOpenedAtLogin, and queries Windows login args (Opus P1-1, P2-1, P2-6, P2-7)', async () => {
        // 1. P1-1: macOS QuitAndInstall closes windows BEFORE emitting before-quit
        const macApp = new FakeElectronAppHost('darwin', '6.3.0-edge.8');
        macApp.LoginItemSettings = { OpenAtLogin: true, WasOpenedAtLogin: true };
        const macFactory = new FakeBrowserWindowFactory();
        const macScreen = new FakeScreenHost();
        const macTray = new FakeTrayHost();
        const macTrayController = new DesktopTrayController({
            TrayHost: macTray,
            WindowFactory: macFactory,
            ScreenHost: macScreen,
            Platform: 'darwin',
            AppName: 'MemberJunction',
        });

        let macShellRef: DesktopAppShell | null = null;
        const macShell = new DesktopAppShell({
            AppHost: macApp,
            WindowFactory: macFactory,
            ScreenHost: macScreen,
            ProtocolHost: new FakeProtocolHost(),
            AssetProtocol: new LocalAssetProtocolHandler(),
            TrayController: macTrayController,
            KeepRunningInBackground: true,
        });
        macShellRef = macShell;

        await macShell.Start();
        const macWin = macShell.MainWindow as FakeBrowserWindow;
        // P2-1 + P2-7: macOS login launch boots hidden and ignores spurious startup activate
        expect(macWin.IsVisible()).toBe(false);
        macApp.Emit('activate');
        expect(macWin.IsVisible()).toBe(false);

        // Explicit wake shows window
        await macShell.EnsureMainWindow();
        expect(macWin.IsVisible()).toBe(true);

        // Simulate ElectronUpdateHostAdapter calling BeginQuitForUpdate before closing windows (no before-quit yet!)
        macShellRef.BeginQuitForUpdate();
        macWin.Close();
        expect(macWin.IsDestroyed()).toBe(true);
        macShell.Dispose();

        // 2. P2-1 & P2-6: Windows reads login item with --launch-hidden args and allows close on session-end
        const winApp = new FakeElectronAppHost('win32', '6.3.0-edge.8');
        const winFactory = new FakeBrowserWindowFactory();
        const winScreen = new FakeScreenHost();
        const winTray = new FakeTrayHost();
        const winTrayController = new DesktopTrayController({
            TrayHost: winTray,
            WindowFactory: winFactory,
            ScreenHost: winScreen,
            Platform: 'win32',
            AppName: 'MemberJunction',
        });
        const winShell = new DesktopAppShell({
            AppHost: winApp,
            WindowFactory: winFactory,
            ScreenHost: winScreen,
            ProtocolHost: new FakeProtocolHost(),
            AssetProtocol: new LocalAssetProtocolHandler(),
            TrayController: winTrayController,
            KeepRunningInBackground: true,
        });
        await winShell.Start();
        expect(winApp.LastGetLoginItemOptions).toEqual({ Args: ['--launch-hidden'] });
        const winMain = winShell.MainWindow as FakeBrowserWindow;
        winMain.Emit('session-end');
        expect(winShell.IsQuitting).toBe(true);
        winMain.Close();
        expect(winMain.IsDestroyed()).toBe(true);
        winShell.Dispose();
    });

    it('sets explicit Resizable: true and documented Electron titleBarStyle/Frame chrome across main, secondary, and tear-off windows, and keeps local connect header draggable', async () => {
        const stateStore = new InMemoryDesktopStateStore();
        const registry = new WorkspaceRegistry({ StateStore: stateStore });
        await registry.Upsert({
            Name: 'Drag UX Workspace',
            ExplorerUrl: 'https://drag-ux.example.com',
            SetActive: true,
        });

        // 1. macOS Connected Explorer: main, additional, and tear-off URL windows set Frame: true + hiddenInset + Resizable: true
        const macFactory = new FakeBrowserWindowFactory();
        const macShell = new DesktopAppShell({
            AppHost: new FakeElectronAppHost('darwin', '6.3.0-edge.8'),
            WindowFactory: macFactory,
            ScreenHost: new FakeScreenHost(),
            ProtocolHost: new FakeProtocolHost(),
            AssetProtocol: new LocalAssetProtocolHandler(),
            WorkspaceRegistry: registry,
        });
        await macShell.Start();
        const macMain = macFactory.CreatedWindows[0]!;
        expect(macMain.Options.Frame).toBe(true);
        expect(macMain.Options.TitleBarStyle).toBe('hiddenInset');
        expect(macMain.Options.Resizable).toBe(true);
        expect(macMain.Options.TrafficLightPosition).toEqual(DesktopAppShell.MACOS_EXPLORER_TRAFFIC_LIGHT_POSITION);

        const macAdditional = (await macShell.OpenAdditionalWindow()) as FakeBrowserWindow;
        expect(macAdditional.Options.Frame).toBe(true);
        expect(macAdditional.Options.TitleBarStyle).toBe('hiddenInset');
        expect(macAdditional.Options.Resizable).toBe(true);

        expect(await macShell.TearOffUrl('/app/crm/accounts', 'Accounts')).toBe(true);
        const macTearOff = macFactory.CreatedWindows.at(-1)!;
        expect(macTearOff.Options.Frame).toBe(true);
        expect(macTearOff.Options.TitleBarStyle).toBe('hiddenInset');
        expect(macTearOff.Options.Resizable).toBe(true);
        expect(macTearOff.Options.TrafficLightPosition).toEqual(DesktopAppShell.MACOS_TEAR_OFF_TRAFFIC_LIGHT_POSITION);
        macShell.Dispose();

        // 2. macOS Local Connect Screen & local TearOffDashboard set Frame: true + hiddenInset + Resizable: true
        const macLocalFactory = new FakeBrowserWindowFactory();
        const macLocalShell = new DesktopAppShell({
            AppHost: new FakeElectronAppHost('darwin', '6.3.0-edge.8'),
            WindowFactory: macLocalFactory,
            ScreenHost: new FakeScreenHost(),
            ProtocolHost: new FakeProtocolHost(),
            AssetProtocol: new LocalAssetProtocolHandler(),
        });
        await macLocalShell.Start();
        expect(macLocalFactory.CreatedWindows[0]!.Options.Frame).toBe(true);
        expect(macLocalFactory.CreatedWindows[0]!.Options.TitleBarStyle).toBe('hiddenInset');
        expect(macLocalFactory.CreatedWindows[0]!.Options.Resizable).toBe(true);

        const macLocalDash = (await macLocalShell.TearOffDashboard('dash-1')) as FakeBrowserWindow;
        expect(macLocalDash.Options.Frame).toBe(true);
        expect(macLocalDash.Options.TitleBarStyle).toBe('hiddenInset');
        expect(macLocalDash.Options.Resizable).toBe(true);
        macLocalShell.Dispose();

        // 3. Windows Connected Explorer sets Frame: true + titleBarStyle: 'hidden' + TitleBarOverlay + Resizable: true
        const winConnectedFactory = new FakeBrowserWindowFactory();
        const winConnectedShell = new DesktopAppShell({
            AppHost: new FakeElectronAppHost('win32', '6.3.0-edge.8'),
            WindowFactory: winConnectedFactory,
            ScreenHost: new FakeScreenHost(),
            ProtocolHost: new FakeProtocolHost(),
            AssetProtocol: new LocalAssetProtocolHandler(),
            WorkspaceRegistry: registry,
        });
        await winConnectedShell.Start();
        expect(winConnectedFactory.CreatedWindows[0]!.Options.Frame).toBe(true);
        expect(winConnectedFactory.CreatedWindows[0]!.Options.TitleBarStyle).toBe('hidden');
        expect(winConnectedFactory.CreatedWindows[0]!.Options.TitleBarOverlay).toBeDefined();
        expect(winConnectedFactory.CreatedWindows[0]!.Options.Resizable).toBe(true);
        winConnectedShell.Dispose();

        // 4. Windows Local Connect Screen renders custom HTML window controls so it stays Frame: false + Resizable: true
        const winLocalFactory = new FakeBrowserWindowFactory();
        const winLocalShell = new DesktopAppShell({
            AppHost: new FakeElectronAppHost('win32', '6.3.0-edge.8'),
            WindowFactory: winLocalFactory,
            ScreenHost: new FakeScreenHost(),
            ProtocolHost: new FakeProtocolHost(),
            AssetProtocol: new LocalAssetProtocolHandler(),
        });
        await winLocalShell.Start();
        expect(winLocalFactory.CreatedWindows[0]!.Options.Frame).toBe(false);
        expect(winLocalFactory.CreatedWindows[0]!.Options.TitleBarStyle).toBe('hidden');
        expect(winLocalFactory.CreatedWindows[0]!.Options.TitleBarOverlay).toBeUndefined();
        expect(winLocalFactory.CreatedWindows[0]!.Options.Resizable).toBe(true);
        winLocalShell.Dispose();

        // 5. Local renderer titlebar keeps header-left draggable and sets both unprefixed app-region & -webkit-app-region
        const rendererComponent = readFileSync(
            resolve(pkgRoot, 'renderer-app', 'app', 'desktop-shell-app.component.ts'),
            'utf8'
        );
        const rendererStyles = readFileSync(resolve(pkgRoot, 'renderer-app', 'styles.scss'), 'utf8');
        expect(rendererComponent).not.toContain('mj-desk-header-left mj-desk-no-drag');
        expect(rendererStyles).toMatch(/(?:^|[\s;{])app-region\s*:\s*drag;/m);
        expect(rendererStyles).toContain('-webkit-app-region: drag;');
        expect(rendererStyles).toMatch(/(?:^|[\s;{])app-region\s*:\s*no-drag;/m);
        expect(rendererStyles).toContain('-webkit-app-region: no-drag;');
    });
});
