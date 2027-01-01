import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { JsonValue, WidgetOpenRecordRequest } from '@memberjunction/interactive-component-types';
import { ElectronUpdateHostAdapter } from '../adapters/electron-update-host-adapter.js';
import { KeychainAuthAdapter } from '../adapters/keychain-auth-adapter.js';
import { InMemoryDesktopStateStore } from '../contracts/electron-host.js';
import { DesktopAppShell, DesktopShortcutManager } from '../main/desktop-app-shell.js';
import { DesktopControlHostManager } from '../control/desktop-control-host-manager.js';
import type { INativeDesktopInputBackend } from '../control/desktop-control-contracts.js';
import { DesktopRealtimeMiniBarController } from '../main/desktop-companion-windows.js';
import { DesktopMediaPermissionsManager } from '../main/desktop-media-permissions.js';
import {
    BuildElectronHostAdapters,
    CreateElectronAutoUpdaterHost,
    CreateElectronIpcMainHost,
    CreateElectronSessionPermissionsHost,
    DEFAULT_DESKTOP_SHELL_URL,
    DEFAULT_OFFLINE_SHELL_URL,
    DEFAULT_PREVIEW_SHELL_URL,
    IsExecutedAsElectronMainEntry,
    ParseDesktopLaunchArgs,
    ResolveDefaultPreloadScriptPath,
    ResolveDefaultTrayIconPath,
    StartDesktopElectronApp,
    type RawElectronApp,
    type RawElectronAutoUpdater,
    type RawElectronIpcMain,
    type RawElectronIpcMainEvent,
    type RawElectronMainModule,
    type RawElectronSessionInstance,
} from '../main/electron-main.js';
import {
    DESKTOP_EVENT_IPC_CHANNELS,
    DESKTOP_INVOKE_IPC_CHANNELS,
    RegisterDesktopIpcHandlers,
} from '../main/ipc-router.js';
import {
    DEFAULT_SHELL_CONTENT_SECURITY_POLICY,
    LocalAssetProtocolHandler,
} from '../main/local-asset-protocol.js';
import {
    DesktopDeepLinkRouter,
    DesktopNotificationManager,
    type DesktopNotificationActionEvent,
} from '../main/notifications-and-deeplinks.js';
import { DesktopTrayController, PinnedDesktopWidgetsManager } from '../main/tray-and-pinned-widgets.js';
import { WorkspaceRegistry } from '../main/workspace-registry.js';
import {
    DESKTOP_BRIDGE_GLOBAL_KEY,
    DESKTOP_IPC_CHANNELS,
    DesktopSecurityError,
    PRELOAD_ALLOWED_ORIGINS_ARG_PREFIX,
    RegisterDesktopPreloadBridge,
    type DesktopPreloadBridgeApi,
    type DesktopShellMenuAction,
} from '../preload/desktop-preload-bridge.js';
import {
    BootstrapElectronPreload,
    BootstrapElectronPreloadSync,
    ResolvePreloadFrameContext,
    type RawElectronPreloadModule,
} from '../preload/electron-preload.js';
import {
    FakeAutoUpdaterHost,
    FakeBrowserWindowFactory,
    FakeContextBridgeHost,
    FakeDesktopCapturerHost,
    FakeElectronAppHost,
    FakeGlobalShortcutHost,
    FakeIpcMainHost,
    FakeIpcRendererHost,
    FakeNotificationFactory,
    FakeProtocolHost,
    FakeSafeStorageHost,
    FakeScreenHost,
    FakeSessionPermissionsHost,
    FakeShellExternalHost,
    FakeSystemPreferencesHost,
    FakeTrayHost,
} from './test-fakes.js';

interface TestHarness {
    Bridge: DesktopPreloadBridgeApi;
    IpcMain: FakeIpcMainHost;
    IpcRenderer: FakeIpcRendererHost;
    AuthAdapter: KeychainAuthAdapter;
    UpdateAdapter: ElectronUpdateHostAdapter;
    AutoUpdater: FakeAutoUpdaterHost;
    NotificationManager: DesktopNotificationManager;
    NotificationFactory: FakeNotificationFactory;
    DeepLinkRouter: DesktopDeepLinkRouter;
    ShellExternal: FakeShellExternalHost;
    TrayController: DesktopTrayController;
    TrayHost: FakeTrayHost;
    PinnedWidgets: PinnedDesktopWidgetsManager;
    MiniBarController: DesktopRealtimeMiniBarController;
    MediaPermissionsManager: DesktopMediaPermissionsManager;
    DesktopCapturer: FakeDesktopCapturerHost;
    SystemPreferences: FakeSystemPreferencesHost;
    SessionPermissions: FakeSessionPermissionsHost;
    AppShell: DesktopAppShell;
    WindowFactory: FakeBrowserWindowFactory;
    WorkspaceRegistry: WorkspaceRegistry;
    Router: ReturnType<typeof RegisterDesktopIpcHandlers>;
    ActionEvents: DesktopNotificationActionEvent[];
    OpenedRecords: WidgetOpenRecordRequest[];
    CustomIntents: Array<{ IntentName: string; Payload: JsonValue }>;
    ClearedPartitions: string[];
}

async function createIpcHarness(): Promise<TestHarness> {
    const appHost = new FakeElectronAppHost('darwin', '6.3.0-edge.2');
    const windowFactory = new FakeBrowserWindowFactory();
    const screenHost = new FakeScreenHost();
    const protocolHost = new FakeProtocolHost();
    const assetProtocol = new LocalAssetProtocolHandler();
    await assetProtocol.RegisterTextAsset('ui/tokens.css', ':root { --mj-bg-page: oklch(0.985 0.003 247); }');
    const stateStore = new InMemoryDesktopStateStore();
    const safeStorage = new FakeSafeStorageHost(true);
    const autoUpdater = new FakeAutoUpdaterHost();
    const trayHost = new FakeTrayHost();
    const notificationFactory = new FakeNotificationFactory();
    const shellExternal = new FakeShellExternalHost();
    const shortcutHost = new FakeGlobalShortcutHost();
    const desktopCapturer = new FakeDesktopCapturerHost();
    const systemPreferences = new FakeSystemPreferencesHost();
    const sessionPermissions = new FakeSessionPermissionsHost();
    desktopCapturer.Sources = [
        {
            Id: 'screen:1:0',
            Name: 'Primary Display',
            DisplayId: '1',
            ThumbnailDataUrl:
                'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==',
            RawSourceHandle: { id: 'screen:1:0' },
        },
    ];
    systemPreferences.StatusByKind = {
        microphone: 'granted',
        camera: 'not-determined',
        screen: 'granted',
    };

    const ipcMain = new FakeIpcMainHost();
    const ipcRenderer = new FakeIpcRendererHost();
    const contextBridge = new FakeContextBridgeHost();

    const actionEvents: DesktopNotificationActionEvent[] = [];
    const openedRecords: WidgetOpenRecordRequest[] = [];
    const customIntents: Array<{ IntentName: string; Payload: JsonValue }> = [];
    const clearedPartitions: string[] = [];

    let shellRef: DesktopAppShell | null = null;
    let routerRef: ReturnType<typeof RegisterDesktopIpcHandlers> | null = null;

    const authAdapter = new KeychainAuthAdapter({ SafeStorage: safeStorage, StateStore: stateStore });
    const notificationManager = new DesktopNotificationManager({
        NotificationFactory: notificationFactory,
        AppHost: appHost,
        OnAction: (evt) => {
            actionEvents.push(evt);
            routerRef?.EmitNotificationAction(evt);
        },
    });
    const deepLinkRouter = new DesktopDeepLinkRouter({
        AppHost: appHost,
        ShellExternalHost: shellExternal,
        OnRoute: async (link) => {
            routerRef?.EmitDeepLinkReceived(link.RawUrl);
            await shellRef?.HandleDeepLink(link);
        },
    });
    const shortcutManager = new DesktopShortcutManager({
        GlobalShortcutHost: shortcutHost,
        Platform: 'darwin',
        OnQuickSummon: async () => {
            await shellRef?.ToggleQuickSummon(true);
        },
    });
    const trayController = new DesktopTrayController({
        TrayHost: trayHost,
        WindowFactory: windowFactory,
        ScreenHost: screenHost,
        OnOpenMainShell: () => void shellRef?.EnsureMainWindow(),
        OnRecordOpenRequested: (req) => shellRef?.OpenRecord(req),
    });
    const pinnedWidgets = new PinnedDesktopWidgetsManager({
        WindowFactory: windowFactory,
        ScreenHost: screenHost,
        StateStore: stateStore,
        OnRecordOpenRequested: (req) => shellRef?.OpenRecord(req),
    });
    const mediaPermissionsManager = new DesktopMediaPermissionsManager({
        Platform: 'darwin',
        SessionPermissionsHost: sessionPermissions,
        DesktopCapturerHost: desktopCapturer,
        SystemPreferencesHost: systemPreferences,
        ShellExternalHost: shellExternal,
        OnDisplayPickerRequested: (req) => routerRef?.EmitDisplayPickerRequested(req),
        OnDisplayPickerDismissed: (evt) => routerRef?.EmitDisplayPickerDismissed(evt),
    });
    const miniBarController = new DesktopRealtimeMiniBarController({
        WindowFactory: windowFactory,
        ScreenHost: screenHost,
        OnStateChanged: (state) => routerRef?.EmitMiniBarStateChanged(state),
        OnAction: async (action) => {
            if (action === 'toggle-screen-share') {
                await shellRef?.EnsureMainWindow();
            }
            routerRef?.EmitMiniBarAction(action);
        },
        OnExpandMainWindow: () => shellRef?.NavigateMain({ Route: 'chat', VoiceSessionActive: true }),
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
    const workspaceRegistry = new WorkspaceRegistry({ StateStore: stateStore });
    const appShell = new DesktopAppShell({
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
        PinnedWidgetsManager: pinnedWidgets,
        MiniBarController: miniBarController,
        MediaPermissionsManager: mediaPermissionsManager,
        WorkspaceRegistry: workspaceRegistry,
        OnRecordOpened: (req) => {
            openedRecords.push(req);
        },
        OnClearPartitionStorage: (partitionId) => {
            clearedPartitions.push(partitionId);
        },
    });
    shellRef = appShell;
    await appShell.Start();

    const router = RegisterDesktopIpcHandlers({
        IpcMain: ipcMain,
        AppShell: appShell,
        AuthAdapter: authAdapter,
        UpdateAdapter: updateAdapter,
        NotificationManager: notificationManager,
        DeepLinkRouter: deepLinkRouter,
        TrayController: trayController,
        PinnedWidgetsManager: pinnedWidgets,
        MiniBarController: miniBarController,
        MediaPermissionsManager: mediaPermissionsManager,
        OnWidgetIntent: (intentName, payload) => {
            customIntents.push({ IntentName: intentName, Payload: payload });
            return { Handled: true };
        },
        BroadcastToWindows: (channel, payload) => {
            ipcRenderer.Emit(channel, payload);
        },
    });
    routerRef = router;

    for (const ch of DESKTOP_INVOKE_IPC_CHANNELS) {
        ipcRenderer.SetHandler(ch, (payload) =>
            ipcMain.Invoke(ch, payload, {
                SenderWindowId: appShell.MainWindow?.Id,
                SenderOrigin: appShell.ActiveWorkspaceOrigin ?? 'app://mj-shell',
            })
        );
    }

    const bridge = RegisterDesktopPreloadBridge({
        ContextBridge: contextBridge,
        IpcRenderer: ipcRenderer,
        Platform: 'darwin',
        FrameContext: {
            Origin: 'app://mj-shell',
            IsTopFrame: true,
            Href: 'app://mj-shell/desktop-preview.html',
        },
    });

    return {
        Bridge: bridge,
        IpcMain: ipcMain,
        IpcRenderer: ipcRenderer,
        AuthAdapter: authAdapter,
        UpdateAdapter: updateAdapter,
        AutoUpdater: autoUpdater,
        NotificationManager: notificationManager,
        NotificationFactory: notificationFactory,
        DeepLinkRouter: deepLinkRouter,
        ShellExternal: shellExternal,
        TrayController: trayController,
        TrayHost: trayHost,
        PinnedWidgets: pinnedWidgets,
        MiniBarController: miniBarController,
        MediaPermissionsManager: mediaPermissionsManager,
        DesktopCapturer: desktopCapturer,
        SystemPreferences: systemPreferences,
        SessionPermissions: sessionPermissions,
        AppShell: appShell,
        WindowFactory: windowFactory,
        WorkspaceRegistry: workspaceRegistry,
        Router: router,
        ActionEvents: actionEvents,
        OpenedRecords: openedRecords,
        CustomIntents: customIntents,
        ClearedPartitions: clearedPartitions,
    };
}

const tempDirs: string[] = [];

afterEach(() => {
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop();
        if (dir) {
            rmSync(dir, { recursive: true, force: true });
        }
    }
});

describe('Main-Process IPC Router & Electron Runtime Bootstrap', () => {
    it('wires every DESKTOP_IPC_CHANNELS channel end-to-end from preload bridge to adapters and controllers', async () => {
        const h = await createIpcHarness();
        expect(Object.values(DESKTOP_IPC_CHANNELS)).toHaveLength(85);
        expect(h.Router.RegisteredChannels).toHaveLength(85);
        expect(h.Router.InvokeChannels).toEqual(DESKTOP_INVOKE_IPC_CHANNELS);
        expect(h.Router.EventChannels).toEqual(DESKTOP_EVENT_IPC_CHANNELS);

        // 1. Auth channels (including P1-1 ServerUrl persistence and P1-2 PKCE start + AuthSessionChanged event)
        expect(await h.Bridge.Auth.HasSession()).toBe(false);
        expect(await h.Bridge.Auth.GetSession()).toBeNull();
        await h.Bridge.Auth.SaveSession({
            AccessToken: 'tok-abc-123',
            ExpiresAtEpochMs: Date.now() + 600_000,
            Provider: 'entra',
            ServerUrl: 'https://api.northstar.example/graphql',
            Email: 'user@memberjunction.org',
        });
        expect(await h.Bridge.Auth.HasSession()).toBe(true);
        const loadedSession = await h.Bridge.Auth.GetSession();
        expect(loadedSession?.AccessToken).toBe('tok-abc-123');
        expect(loadedSession?.Provider).toBe('entra');
        expect(loadedSession?.ServerUrl).toBe('https://api.northstar.example/graphql');
        await h.Bridge.Auth.ClearSession();
        expect(await h.Bridge.Auth.HasSession()).toBe(false);

        const pkceOpened = await h.Bridge.Auth.StartPkceLogin({
            ClientId: 'mj-desktop-client',
            ServerUrl: 'https://api.northstar.example/graphql',
            Provider: 'entra',
            AuthorizationEndpoint: 'https://login.microsoftonline.com/tenant/oauth2/v2.0/authorize',
            TokenEndpoint: 'https://login.microsoftonline.com/tenant/oauth2/v2.0/token',
        });
        expect(pkceOpened).toBe(true);
        const openedPkceUrl = h.ShellExternal.OpenedUrls.pop();
        expect(openedPkceUrl).toBeTruthy();
        expect(openedPkceUrl).toContain('code_challenge_method=S256');
        expect(openedPkceUrl).toContain('state=');

        const authEvents: JsonValue[] = [];
        const unsubAuth = h.Bridge.Auth.OnSessionChanged((evt) => authEvents.push(evt));
        h.Router.EmitAuthSessionChanged({
            Authenticated: true,
            ServerUrl: 'https://api.northstar.example/graphql',
            Provider: 'entra',
        });
        expect(authEvents).toEqual([
            { Authenticated: true, ServerUrl: 'https://api.northstar.example/graphql', Provider: 'entra' },
        ]);
        unsubAuth();

        // 2. Update channels + UpdateStateChanged event push
        const initialSnap = await h.Bridge.Updates.GetSnapshot();
        expect(initialSnap.status).toBe('idle');
        const observedStatuses: string[] = [];
        const unsubUpdates = h.Bridge.Updates.Subscribe((snap) => {
            observedStatuses.push(snap.status);
        });
        h.AutoUpdater.NextCheckResult = { UpdateAvailable: true, Version: '6.4.0' };
        const checkedSnap = await h.Bridge.Updates.CheckForUpdates();
        expect(checkedSnap.status).toBe('ready-to-apply');
        expect(observedStatuses).toContain('checking');
        expect(observedStatuses).toContain('downloading');
        expect(observedStatuses).toContain('ready-to-apply');
        await h.Bridge.Updates.ApplyUpdate();
        expect(h.AutoUpdater.QuitAndInstallCalls).toHaveLength(1);
        unsubUpdates();

        // 3. Notifications + NotifyActionClicked event push
        const clickedPayloads: Array<JsonValue | undefined> = [];
        const unsubNotify = h.Bridge.Notifications.OnActionClicked((payload) => {
            clickedPayloads.push(payload);
        });
        await h.Bridge.Notifications.Show({
            Title: 'Review Ready',
            Body: 'Contract #94 needs sign-off',
            Tag: 'review-94',
            IncrementBadge: true,
            ClickDeepLinkUrl: 'mj://approval/APPR-94',
        });
        expect(h.NotificationManager.UnreadBadgeCount).toBe(1);
        h.NotificationFactory.Created[0]?.TriggerClick();
        expect(clickedPayloads).toHaveLength(1);
        await h.Bridge.Notifications.SetBadgeCount(4);
        expect(h.NotificationManager.UnreadBadgeCount).toBe(4);
        unsubNotify();

        // 4. Deep links + DeepLinkReceived event push
        const receivedDeepLinks: string[] = [];
        const unsubDeepLink = h.Bridge.DeepLinks.Subscribe((url) => {
            receivedDeepLinks.push(url);
        });
        expect(await h.Bridge.DeepLinks.OpenExternal('https://docs.memberjunction.org')).toBe(true);
        expect(await h.Bridge.DeepLinks.OpenExternal('javascript:alert(1)')).toBe(false);
        expect(h.ShellExternal.OpenedUrls).toEqual(['https://docs.memberjunction.org']);
        await h.DeepLinkRouter.HandleIncomingUrl('mj://chat/conv-900');
        expect(receivedDeepLinks).toEqual(['mj://chat/conv-900']);
        expect(h.AppShell.CurrentNavigation.ChatConversationId).toBe('conv-900');
        unsubDeepLink();

        // 5. Shell navigation, tear-off dashboard, and record open routing
        await h.Bridge.Shell.Navigate('dashboards', { DashboardId: 'dash-ops' });
        expect(h.AppShell.CurrentNavigation.Route).toBe('dashboards');
        expect(h.AppShell.CurrentNavigation.DashboardId).toBe('dash-ops');

        await h.Bridge.Shell.TearOffDashboard('dash-exec');
        expect(h.AppShell.OpenDashboardWindows.has('dash-exec')).toBe(true);

        await h.Bridge.Shell.OpenRecord({
            entityName: 'MJ: Accounts',
            primaryKey: [{ fieldName: 'ID', value: 'ACC-77' }],
        });
        expect(h.OpenedRecords[0]?.entityName).toBe('MJ: Accounts');

        // 6. Tray popover & Pinned Desktop Widgets channels + upward intents
        await h.Bridge.Shell.EmitWidgetIntent('TrayTogglePopover', {});
        expect(h.TrayController.IsPopoverVisible).toBe(true);
        await h.Bridge.Shell.EmitWidgetIntent('RecordOpenRequested', {
            SourceSurface: 'tray',
            entityName: 'MJ: Tasks',
            primaryKey: [{ fieldName: 'ID', value: 'TASK-88' }],
        });
        expect(h.TrayController.IsPopoverVisible).toBe(false);
        expect(h.OpenedRecords[1]?.entityName).toBe('MJ: Tasks');

        await h.Bridge.Shell.PinDesktopWidget({
            PlacementId: 'pin-mrr',
            ComponentName: 'Metrics.MRR',
            Title: 'MRR',
            SizeClass: 'sm',
            PinMode: 'floating-hud',
            Bounds: { X: 40, Y: 40, Width: 320, Height: 200 },
        });
        expect(h.PinnedWidgets.GetPinnedWidget('pin-mrr')).toBeDefined();

        await h.Bridge.Shell.EmitWidgetIntent('WidgetSetPinMode', {
            PlacementId: 'pin-mrr',
            PinMode: 'wallpaper',
        });
        expect(h.PinnedWidgets.GetPinnedWidget('pin-mrr')?.Config.PinMode).toBe('wallpaper');

        await h.Bridge.Shell.EmitWidgetIntent('RecordOpenRequested', {
            PlacementId: 'pin-mrr',
            entityName: 'MJ: Opportunities',
            primaryKey: [{ fieldName: 'ID', value: 'OPP-19' }],
        });
        expect(h.OpenedRecords[2]?.entityName).toBe('MJ: Opportunities');

        await h.Bridge.Shell.EmitWidgetIntent('CustomWidgetPing', { Value: 42 });
        expect(h.CustomIntents).toEqual([{ IntentName: 'CustomWidgetPing', Payload: { Value: 42 } }]);

        await h.Bridge.Shell.UnpinDesktopWidget('pin-mrr');
        expect(h.PinnedWidgets.GetPinnedWidget('pin-mrr')).toBeUndefined();

        // 7. Media permissions, desktopCapturer listing, & Companion overlays (Quick Summon + Floating Mini-Bar)
        expect(await h.Bridge.Media.GetPermissionStatus('microphone')).toBe('granted');
        const allPerms = await h.Bridge.Media.GetAllPermissions();
        expect(allPerms.Screen).toBe('granted');
        expect(await h.Bridge.Media.AskForMediaAccess('camera')).toBe(true);
        expect(await h.Bridge.Media.OpenSystemPreferences('screen')).toBe(true);
        const sources = await h.Bridge.Media.ListDisplaySources();
        expect(sources).toHaveLength(1);
        expect(sources[0]?.Id).toBe('screen:1:0');

        const miniBarStates: JsonValue[] = [];
        const miniBarActions: string[] = [];
        const unsubMiniState = h.Bridge.Companion.OnMiniBarStateChanged((s) => miniBarStates.push(s));
        const unsubMiniAct = h.Bridge.Companion.OnMiniBarAction((a) => miniBarActions.push(a));

        expect(await h.Bridge.Companion.ToggleQuickSummon(false)).toBe(true);
        await h.Bridge.Companion.HideQuickSummon();
        expect(h.AppShell.QuickSummonWindow?.IsVisible()).toBe(false);

        await h.Bridge.Companion.ShowMiniBar({ Active: true, Status: 'connected', AgentName: 'Northstar Ops' });
        expect(h.MiniBarController.IsVisible).toBe(true);
        await h.Bridge.Companion.SendMiniBarAction('toggle-mic');
        expect(miniBarActions).toEqual(['toggle-mic']);
        expect(miniBarStates.length).toBeGreaterThanOrEqual(2);
        await h.Bridge.Companion.HideMiniBar();
        expect(h.MiniBarController.IsVisible).toBe(false);
        unsubMiniState();
        unsubMiniAct();

        // 8. Unified Explorer Shell channels (ConnectWorkspace, Handshake, TearOffUrl, SetTitleBarOverlayTheme, Workspaces, MenuAction)
        // H3: Shell.ConnectWorkspace connects cleanly from app://mj-shell and returns { Success: true, Workspace }
        const connectResult = await h.Bridge.Shell.ConnectWorkspace('https://explorer.northstar.example');
        expect(connectResult).toMatchObject({
            Success: true,
            Workspace: { ExplorerOrigin: 'https://explorer.northstar.example', IsActive: true },
        });

        const wsEntry = h.WorkspaceRegistry.GetActive()!;
        expect(await h.Bridge.Shell.SwitchWorkspace(wsEntry.Id)).toBe(true);
        const listedWs = await h.Bridge.Shell.ListWorkspaces();
        expect(listedWs).toHaveLength(1);
        expect(listedWs[0]?.Id).toBe(wsEntry.Id);

        const handshake = await h.Bridge.Shell.Handshake({ Version: '6.3.0' });
        expect(handshake).toMatchObject({
            Accepted: true,
            DesktopVersion: '6.3.0-edge.2',
            Platform: 'darwin',
            WorkspaceId: wsEntry.Id,
            WorkspaceName: wsEntry.Name,
            ExplorerUrl: wsEntry.ExplorerUrl,
            SupportsTitleBarOverlay: false,
            SupportsTearOffUrl: true,
            TitleBarOverlayEnabled: false,
        });

        expect(await h.Bridge.Shell.TearOffUrl('/app/crm/accounts?view=all', 'Accounts')).toBe(true);
        expect(h.AppShell.OpenTearOffUrlWindows.has('/app/crm/accounts?view=all')).toBe(true);

        // macOS returns false for Windows/Linux titleBarOverlay theme updates
        expect(
            await h.Bridge.Shell.SetTitleBarOverlayTheme({ Color: '#ffffff', SymbolColor: '#111827', Height: 60 })
        ).toBe(false);

        const receivedMenuActions: DesktopShellMenuAction[] = [];
        const unsubMenu = h.Bridge.Shell.OnMenuAction((action) => receivedMenuActions.push(action));
        h.Router.EmitShellMenuAction('omnibar');
        h.Router.EmitShellMenuAction('tear-off-active-tab');
        expect(receivedMenuActions).toEqual(['omnibar', 'tear-off-active-tab']);
        unsubMenu();

        expect(await h.Bridge.Shell.ManageWorkspaces()).toBe(true);
        expect(await h.Bridge.Shell.RemoveWorkspace(wsEntry.Id)).toBe(true);
        expect(await h.Bridge.Shell.ListWorkspaces()).toHaveLength(0);
    });

    it('enforces strict payload validation, fail-closed unknown channel rejection, and Dispose() cleanup', async () => {
        const h = await createIpcHarness();

        // Unknown and event-only channels fail closed
        await expect(h.Router.InvokeChannel('mj:evil:exec', {})).rejects.toThrow(DesktopSecurityError);
        await expect(h.Router.InvokeChannel(DESKTOP_IPC_CHANNELS.UpdateStateChanged, {})).rejects.toThrow(
            DesktopSecurityError
        );
        expect(() => h.Router.EmitDeepLinkReceived('https://evil.com/phish')).toThrow(DesktopSecurityError);
        // P1-2: Never broadcast raw OAuth authorization code deep links to renderer windows
        expect(() =>
            h.Router.EmitDeepLinkReceived('mj://auth/callback?code=secret-code&state=csrf-nonce')
        ).toThrow(DesktopSecurityError);

        // P1-1: Reject insecure non-loopback HTTP ServerUrl on AuthSaveSession
        await expect(
            h.IpcMain.Invoke(DESKTOP_IPC_CHANNELS.AuthSaveSession, {
                AccessToken: 'tok-1',
                ExpiresAtEpochMs: Date.now() + 60_000,
                Provider: 'oidc',
                ServerUrl: 'http://remote.insecure.example/graphql',
            })
        ).rejects.toThrow(DesktopSecurityError);

        // Malformed payloads across channels fail closed with DesktopSecurityError
        await expect(h.IpcMain.Invoke(DESKTOP_IPC_CHANNELS.AuthGetSession, { Unexpected: true })).rejects.toThrow(
            DesktopSecurityError
        );
        await expect(
            h.IpcMain.Invoke(DESKTOP_IPC_CHANNELS.AuthSaveSession, { AccessToken: '', Provider: 'invalid' })
        ).rejects.toThrow(DesktopSecurityError);
        await expect(
            h.IpcMain.Invoke(DESKTOP_IPC_CHANNELS.NotifyShow, {
                Title: 'Bad',
                Body: 'Link',
                ClickDeepLinkUrl: 'javascript:alert(1)',
            })
        ).rejects.toThrow(DesktopSecurityError);
        await expect(h.IpcMain.Invoke(DESKTOP_IPC_CHANNELS.NotifySetBadge, -5)).rejects.toThrow(DesktopSecurityError);
        await expect(h.IpcMain.Invoke(DESKTOP_IPC_CHANNELS.DeepLinkOpenExternal, '   ')).rejects.toThrow(
            DesktopSecurityError
        );
        await expect(
            h.IpcMain.Invoke(DESKTOP_IPC_CHANNELS.ShellNavigate, { Route: 'admin-root' })
        ).rejects.toThrow(DesktopSecurityError);
        await expect(h.IpcMain.Invoke(DESKTOP_IPC_CHANNELS.ShellTearOffDashboard, '')).rejects.toThrow(
            DesktopSecurityError
        );
        await expect(
            h.IpcMain.Invoke(DESKTOP_IPC_CHANNELS.ShellRecordOpenRequested, { entityName: 'MJ: Tasks', primaryKey: [] })
        ).rejects.toThrow(DesktopSecurityError);
        await expect(
            h.IpcMain.Invoke(DESKTOP_IPC_CHANNELS.WidgetPinDesktop, {
                PlacementId: 'p1',
                ComponentName: 'X',
                Title: 'T',
                SizeClass: 'sm',
                PinMode: 'invalid-mode',
                Bounds: { X: 0, Y: 0, Width: 300, Height: 200 },
            })
        ).rejects.toThrow(DesktopSecurityError);
        await expect(
            h.IpcMain.Invoke(DESKTOP_IPC_CHANNELS.WidgetEmitIntent, { IntentName: '   ', Payload: {} })
        ).rejects.toThrow(DesktopSecurityError);
        await expect(
            h.IpcMain.Invoke(DESKTOP_IPC_CHANNELS.MediaGetPermissionStatus, 'clipboard')
        ).rejects.toThrow(DesktopSecurityError);
        await expect(
            h.IpcMain.Invoke(DESKTOP_IPC_CHANNELS.MediaAskPermission, 'screen')
        ).rejects.toThrow(DesktopSecurityError);
        await expect(
            h.IpcMain.Invoke(DESKTOP_IPC_CHANNELS.MediaOpenSystemPreferences, 'root-shell')
        ).rejects.toThrow(DesktopSecurityError);
        await expect(
            h.IpcMain.Invoke(DESKTOP_IPC_CHANNELS.CompanionMiniBarAction, 'delete-all')
        ).rejects.toThrow(DesktopSecurityError);

        // Unified Shell IPC validation: tear-off traversal, invalid overlay colors/heights, bad workspace payloads
        await expect(
            h.IpcMain.Invoke(DESKTOP_IPC_CHANNELS.ShellTearOffUrl, { RelativePath: '/../etc/passwd' })
        ).rejects.toThrow(DesktopSecurityError);
        await expect(
            h.IpcMain.Invoke(DESKTOP_IPC_CHANNELS.ShellTearOffUrl, { RelativePath: '//evil.example.com/x' })
        ).rejects.toThrow(DesktopSecurityError);
        await expect(
            h.IpcMain.Invoke(DESKTOP_IPC_CHANNELS.ShellTearOffUrl, { RelativePath: 'https://evil.example.com/x' })
        ).rejects.toThrow(DesktopSecurityError);
        await expect(
            h.IpcMain.Invoke(DESKTOP_IPC_CHANNELS.ShellTearOffUrl, { RelativePath: 'javascript:alert(1)' })
        ).rejects.toThrow(DesktopSecurityError);
        await expect(
            h.IpcMain.Invoke(DESKTOP_IPC_CHANNELS.ShellSetTitleBarOverlayTheme, {
                Color: 'not-a-color',
                SymbolColor: '#fff',
            })
        ).rejects.toThrow(DesktopSecurityError);
        await expect(
            h.IpcMain.Invoke(DESKTOP_IPC_CHANNELS.ShellSetTitleBarOverlayTheme, {
                Color: '#ffffff',
                SymbolColor: '#000000',
                Height: 500,
            })
        ).rejects.toThrow(DesktopSecurityError);
        await expect(
            h.IpcMain.Invoke(DESKTOP_IPC_CHANNELS.ShellHandshake, 'invalid-string')
        ).rejects.toThrow(DesktopSecurityError);
        await expect(
            h.IpcMain.Invoke(DESKTOP_IPC_CHANNELS.ShellRemoveWorkspace, { WorkspaceId: '   ' })
        ).rejects.toThrow(DesktopSecurityError);
        await expect(
            h.IpcMain.Invoke(DESKTOP_IPC_CHANNELS.ShellListWorkspaces, { Unexpected: true })
        ).rejects.toThrow(DesktopSecurityError);
        await expect(
            h.IpcMain.Invoke(DESKTOP_IPC_CHANNELS.ShellManageWorkspaces, { Unexpected: true })
        ).rejects.toThrow(DesktopSecurityError);
        await expect(
            h.Router.InvokeChannel(DESKTOP_IPC_CHANNELS.ShellMenuAction, 'omnibar')
        ).rejects.toThrow(DesktopSecurityError);

        // Router without custom OnWidgetIntent rejects unrecognized widget intents fail-closed
        const strictIpc = new FakeIpcMainHost();
        const strictRouter = RegisterDesktopIpcHandlers({
            IpcMain: strictIpc,
            AppShell: h.AppShell,
            AuthAdapter: h.AuthAdapter,
            UpdateAdapter: h.UpdateAdapter,
            NotificationManager: h.NotificationManager,
            DeepLinkRouter: h.DeepLinkRouter,
            TrayController: h.TrayController,
            PinnedWidgetsManager: h.PinnedWidgets,
        });
        await expect(
            strictRouter.InvokeChannel(DESKTOP_IPC_CHANNELS.WidgetEmitIntent, { IntentName: 'UnknownIntent', Payload: {} })
        ).rejects.toThrow(DesktopSecurityError);
        strictRouter.Dispose();

        // Dispose unregisters all handlers and unsubscribes update listener
        h.Router.Dispose();
        expect(h.Router.IsDisposed()).toBe(true);
        expect(h.IpcMain.RemovedHandlers).toHaveLength(DESKTOP_INVOKE_IPC_CHANNELS.length);
        for (const ch of DESKTOP_INVOKE_IPC_CHANNELS) {
            expect(h.IpcMain.HasHandler(ch)).toBe(false);
        }
        await expect(h.Router.InvokeChannel(DESKTOP_IPC_CHANNELS.AuthHasSession)).rejects.toThrow(
            DesktopSecurityError
        );
        await expect(h.IpcMain.Invoke(DESKTOP_IPC_CHANNELS.AuthHasSession)).rejects.toThrow();

        // Idempotent second Dispose()
        h.Router.Dispose();
        expect(h.IpcMain.RemovedHandlers).toHaveLength(DESKTOP_INVOKE_IPC_CHANNELS.length);
    });

    it('enforces opaque-origin iframe exclusion in electron-preload.ts', async () => {
        const exposed = new Map<string, object>();
        const preloadMod: RawElectronPreloadModule = {
            ContextBridge: {
                exposeInMainWorld: (apiKey, api) => {
                    exposed.set(apiKey, api);
                },
            },
            IpcRenderer: {
                invoke: async () => true,
                send: () => undefined,
                on: () => undefined,
                removeListener: () => undefined,
            },
        };

        // Opaque-origin ("null") iframe must fail closed before exposing anything
        await expect(
            BootstrapElectronPreload({
                ElectronModule: preloadMod,
                Platform: 'darwin',
                FrameContext: { Origin: 'null', IsTopFrame: false, Href: 'about:srcdoc' },
            })
        ).rejects.toThrow(DesktopSecurityError);

        // Untrusted remote web origin fails closed
        await expect(
            BootstrapElectronPreload({
                ElectronModule: preloadMod,
                Platform: 'linux',
                FrameContext: { Origin: 'https://untrusted.example.com', IsTopFrame: true, Href: 'https://untrusted.example.com' },
            })
        ).rejects.toThrow(DesktopSecurityError);

        // Missing window fails closed to opaque origin
        expect(ResolvePreloadFrameContext(undefined)).toEqual({ Origin: 'null', Href: '', IsTopFrame: false });
        expect(exposed.size).toBe(0);

        // Trusted top-level app://mj-shell frame receives frozen bridge
        const api = await BootstrapElectronPreload({
            ElectronModule: preloadMod,
            Platform: 'win32',
            FrameContext: { Origin: 'app://mj-shell', IsTopFrame: true, Href: 'app://mj-shell/index.html' },
        });
        expect(exposed.get(DESKTOP_BRIDGE_GLOBAL_KEY)).toBe(api);
        expect(Object.isFrozen(api)).toBe(true);
        expect(await api.Auth.HasSession()).toBe(true);

        // Allowlisted dev --url origin propagated via additionalArguments exposes frozen bridge synchronously
        const devExposed = new Map<string, object>();
        const devPreloadMod: RawElectronPreloadModule = {
            ContextBridge: {
                exposeInMainWorld: (apiKey, exposedApi) => {
                    devExposed.set(apiKey, exposedApi);
                },
            },
            IpcRenderer: preloadMod.IpcRenderer,
        };
        const devApi = BootstrapElectronPreloadSync({
            ElectronModule: devPreloadMod,
            Platform: 'darwin',
            Argv: ['electron', '--type=renderer', `${PRELOAD_ALLOWED_ORIGINS_ARG_PREFIX}http://127.0.0.1:4201`],
            FrameContext: { Origin: 'http://127.0.0.1:4201', IsTopFrame: true, Href: 'http://127.0.0.1:4201/' },
        });
        expect(devExposed.get(DESKTOP_BRIDGE_GLOBAL_KEY)).toBe(devApi);
        expect(Object.isFrozen(devApi)).toBe(true);

        // Nested opaque iframe under allowlisted dev origin is still denied bridge access
        expect(() =>
            BootstrapElectronPreloadSync({
                ElectronModule: devPreloadMod,
                Platform: 'darwin',
                Argv: ['electron', `${PRELOAD_ALLOWED_ORIGINS_ARG_PREFIX}http://127.0.0.1:4201`],
                FrameContext: { Origin: 'null', IsTopFrame: false, Href: 'about:srcdoc' },
            })
        ).toThrow(DesktopSecurityError);
    });

    it('parses CLI flags, binds Electron*Host adapters, enforces ipcMain sender origin, and captures PNG smoke screenshot', async () => {
        // Default launch loads the real bundled Angular renderer (app://mj-shell/index.html)
        expect(ParseDesktopLaunchArgs([])).toEqual({
            PreviewMode: false,
            TargetUrl: DEFAULT_DESKTOP_SHELL_URL,
        });
        expect(ParseDesktopLaunchArgs(['--preview'])).toEqual({
            PreviewMode: true,
            TargetUrl: DEFAULT_PREVIEW_SHELL_URL,
        });
        expect(ParseDesktopLaunchArgs(['--launch-hidden'])).toEqual({
            PreviewMode: false,
            TargetUrl: DEFAULT_DESKTOP_SHELL_URL,
            LaunchHidden: true,
        });
        expect(ParseDesktopLaunchArgs(['--url=https://explorer.memberjunction.org', '--capture-screenshot=./shot.png'])).toMatchObject({
            PreviewMode: false,
            TargetUrl: 'https://explorer.memberjunction.org/',
        });
        expect(() => ParseDesktopLaunchArgs(['--url=javascript:alert(1)'])).toThrow(DesktopSecurityError);

        // Verify real generated PNG tray icon assets exist for macOS template + Windows/Linux
        const macTrayPath = ResolveDefaultTrayIconPath('darwin');
        const winTrayPath = ResolveDefaultTrayIconPath('win32');
        expect(existsSync(macTrayPath)).toBe(true);
        expect(existsSync(winTrayPath)).toBe(true);
        expect(readFileSync(macTrayPath).subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
        expect(readFileSync(winTrayPath).subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));

        const tmpDir = mkdtempSync(join(tmpdir(), 'mj-desktop-e2e-'));
        tempDirs.push(tmpDir);
        const screenshotFile = join(tmpDir, 'smoke.png');
        const pngHeader = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

        const registeredSchemes: Array<{ scheme: string; privileges: object }> = [];
        const protocolHandlers = new Map<string, (req: Request) => Promise<Response>>();
        const ipcHandlers = new Map<
            string,
            (event: RawElectronIpcMainEvent, payload?: JsonValue) => Promise<JsonValue | void> | JsonValue | void
        >();
        const capturedWindowOptions: object[] = [];
        let quitCount = 0;

        class MockBrowserWindow {
            public readonly id = 101;
            public readonly webContents = {
                send: () => undefined,
                capturePage: async () => ({ toPNG: () => pngHeader }),
                setWindowOpenHandler: () => undefined,
                on: () => undefined,
            };
            private visible = true;
            private destroyed = false;
            private bounds = { x: 0, y: 0, width: 1280, height: 820 };
            constructor(opts: object) {
                capturedWindowOptions.push(opts);
            }
            public async loadURL(): Promise<void> {}
            public show(): void { this.visible = true; }
            public hide(): void { this.visible = false; }
            public focus(): void {}
            public close(): void { this.destroyed = true; }
            public destroy(): void { this.destroyed = true; }
            public isDestroyed(): boolean { return this.destroyed; }
            public isVisible(): boolean { return this.visible; }
            public getBounds() { return this.bounds; }
            public setBounds(b: { x: number; y: number; width: number; height: number }): void { this.bounds = b; }
            public setAlwaysOnTop(): void {}
            public on(): void {}
        }

        class MockNotification {
            public static isSupported(): boolean { return true; }
            public show(): void {}
            public close(): void {}
            public on(): void {}
        }

        const mockElectron: RawElectronMainModule = {
            App: {
                getVersion: () => '6.3.0-edge.2',
                getPath: () => tmpDir,
                isPackaged: false,
                getLocale: () => 'en-US',
                setAsDefaultProtocolClient: () => true,
                quit: () => { quitCount += 1; },
                relaunch: () => undefined,
                whenReady: async () => undefined,
                on: () => undefined,
            },
            BrowserWindow: MockBrowserWindow,
            Screen: {
                getAllDisplays: () => [
                    {
                        id: 1,
                        bounds: { x: 0, y: 0, width: 1920, height: 1080 },
                        workArea: { x: 0, y: 25, width: 1920, height: 1055 },
                        scaleFactor: 2,
                    },
                ],
                getPrimaryDisplay: () => ({
                    id: 1,
                    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
                    workArea: { x: 0, y: 25, width: 1920, height: 1055 },
                    scaleFactor: 2,
                }),
                getDisplayMatching: () => ({
                    id: 1,
                    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
                    workArea: { x: 0, y: 25, width: 1920, height: 1055 },
                    scaleFactor: 2,
                }),
            },
            Protocol: {
                registerSchemesAsPrivileged: (schemes) => {
                    registeredSchemes.push(...schemes);
                },
                handle: (scheme, handler) => {
                    protocolHandlers.set(scheme, handler);
                },
            },
            SafeStorage: {
                isEncryptionAvailable: () => true,
                encryptString: (txt) => Buffer.from(txt, 'utf8'),
                decryptString: (buf) => Buffer.from(buf).toString('utf8'),
            },
            GlobalShortcut: {
                register: () => true,
                unregister: () => undefined,
                unregisterAll: () => undefined,
                isRegistered: () => true,
            },
            Notification: MockNotification,
            IpcMain: {
                handle: (ch, listener) => {
                    ipcHandlers.set(ch, listener);
                },
                removeHandler: (ch) => {
                    ipcHandlers.delete(ch);
                },
                on: () => undefined,
            },
            Shell: {
                openExternal: async () => undefined,
            },
        };

        // Also verify BuildElectronHostAdapters enforces senderFrame origin on ipcMain (fail-closed)
        const adapters = BuildElectronHostAdapters(mockElectron);
        adapters.IpcMainHost.Handle(DESKTOP_IPC_CHANNELS.AuthHasSession, () => true);
        const rawHandler = ipcHandlers.get(DESKTOP_IPC_CHANNELS.AuthHasSession);
        expect(rawHandler).toBeDefined();
        await expect(
            rawHandler!({})
        ).rejects.toThrow(DesktopSecurityError);
        await expect(
            rawHandler!({ senderFrame: null })
        ).rejects.toThrow(DesktopSecurityError);
        await expect(
            rawHandler!({ senderFrame: { origin: 'null' } })
        ).rejects.toThrow(DesktopSecurityError);
        const topFrame = { origin: 'app://mj-shell' };
        const childFrame = { origin: 'app://mj-shell' };
        await expect(
            rawHandler!({ senderFrame: childFrame, sender: { mainFrame: topFrame } })
        ).rejects.toThrow(DesktopSecurityError);
        expect(
            await rawHandler!({ senderFrame: { origin: 'app://mj-shell' } })
        ).toBe(true);
        adapters.IpcMainHost.RemoveHandler(DESKTOP_IPC_CHANNELS.AuthHasSession);

        // Full StartDesktopElectronApp bootstrap with --preview + --capture-screenshot
        const bootResult = await StartDesktopElectronApp({
            Argv: ['--preview', `--capture-screenshot=${screenshotFile}`],
            ElectronModule: mockElectron,
            UserDataDir: tmpDir,
        });

        expect(registeredSchemes[0]?.scheme).toBe('app');
        expect(bootResult.ScreenshotWrittenPath).toBe(screenshotFile);
        expect(readFileSync(screenshotFile)).toEqual(Buffer.from(pngHeader));
        expect(quitCount).toBe(1);
        expect(bootResult.IpcRouter.IsDisposed()).toBe(true);

        // Verify BrowserWindow enforced hardened webPreferences and .cjs preload path
        const firstWinOpts = capturedWindowOptions[0];
        const webPrefs = Reflect.get(firstWinOpts, 'webPreferences');
        expect(Reflect.get(webPrefs, 'contextIsolation')).toBe(true);
        expect(Reflect.get(webPrefs, 'nodeIntegration')).toBe(false);
        expect(Reflect.get(webPrefs, 'sandbox')).toBe(true);
        expect(Reflect.get(webPrefs, 'webSecurity')).toBe(true);
        expect(Reflect.get(webPrefs, 'allowRunningInsecureContent')).toBe(false);
        expect(String(Reflect.get(webPrefs, 'preload'))).toMatch(/electron-preload\.cjs$/);
        expect(ResolveDefaultPreloadScriptPath()).toMatch(/electron-preload\.cjs$/);

        // Verify app:// protocol serves tokens.css, desktop-preview.html (with strict CSP), and desktop-preview.js offline
        const appHandler = protocolHandlers.get('app');
        expect(appHandler).toBeDefined();
        const cssResp = await appHandler!(new Request('app://mj-libs/ui/tokens.css'));
        expect(cssResp.status).toBe(200);
        expect(cssResp.headers.get('X-MJ-SRI-Verified')).toMatch(/^sha384-/);

        const htmlResp = await appHandler!(new Request('app://mj-shell/desktop-preview.html'));
        expect(htmlResp.status).toBe(200);
        expect(htmlResp.headers.get('Content-Type')).toContain('text/html');
        expect(htmlResp.headers.get('Content-Security-Policy')).toBe(DEFAULT_SHELL_CONTENT_SECURITY_POLICY);

        const jsResp = await appHandler!(new Request('app://mj-shell/desktop-preview.js'));
        expect(jsResp.status).toBe(200);
        expect(jsResp.headers.get('Content-Type')).toContain('javascript');
        expect(jsResp.headers.get('X-MJ-SRI-Verified')).toMatch(/^sha384-/);

        const offlineResp = await appHandler!(new Request(DEFAULT_OFFLINE_SHELL_URL));
        expect(offlineResp.status).toBe(200);
        expect(offlineResp.headers.get('Content-Type')).toContain('text/html');
        expect(offlineResp.headers.get('Content-Security-Policy')).toBe(DEFAULT_SHELL_CONTENT_SECURITY_POLICY);

        // Verify --url dev origin propagates unified allowlist into webPreferences.additionalArguments and ipcMain
        capturedWindowOptions.length = 0;
        const devBootResult = await StartDesktopElectronApp({
            Argv: ['--url=http://127.0.0.1:4291/'],
            ElectronModule: mockElectron,
            UserDataDir: tmpDir,
        });
        const devWebPrefs = Reflect.get(capturedWindowOptions[0], 'webPreferences');
        expect(Reflect.get(devWebPrefs, 'additionalArguments')).toEqual([
            `${PRELOAD_ALLOWED_ORIGINS_ARG_PREFIX}http://127.0.0.1:4291`,
        ]);
        const devIpcHandler = ipcHandlers.get(DESKTOP_IPC_CHANNELS.AuthHasSession);
        expect(devIpcHandler).toBeDefined();
        const devFrame = { origin: 'http://127.0.0.1:4291' };
        expect(await devIpcHandler!({ senderFrame: devFrame, sender: { mainFrame: devFrame } })).toBe(false);
        await expect(
            devIpcHandler!({ senderFrame: { origin: 'https://evil.example.com' } })
        ).rejects.toThrow(DesktopSecurityError);
        devBootResult.Dispose();
    });

    it('detects Electron main entrypoint resiliently when Playwright prepends inspector flags', () => {
        const fakePkgRoot = resolve('/tmp/mj-desktop-entry-test');
        const fakeEntryPath = resolve(fakePkgRoot, 'dist', 'main', 'electron-main.js');
        const fakeModuleUrl = pathToFileURL(fakeEntryPath).href;
        const electronVersions = { electron: '35.0.0', node: '22.14.0' };

        // Standard direct Electron launch
        expect(
            IsExecutedAsElectronMainEntry(['/usr/bin/electron', fakeEntryPath, '--preview'], fakeModuleUrl, electronVersions)
        ).toBe(true);

        // Playwright _electron.launch() prepends --inspect=0 and --remote-debugging-port=0
        expect(
            IsExecutedAsElectronMainEntry(
                ['/usr/bin/electron', '--inspect=0', '--remote-debugging-port=0', fakeEntryPath, '--preview'],
                fakeModuleUrl,
                electronVersions
            )
        ).toBe(true);

        // Package directory launch (electron packages/DesktopApp)
        expect(
            IsExecutedAsElectronMainEntry(
                ['/usr/bin/electron', '--inspect=0', fakePkgRoot, '--preview'],
                fakeModuleUrl,
                electronVersions
            )
        ).toBe(true);

        // Plain Node / Vitest without process.versions.electron returns false
        expect(
            IsExecutedAsElectronMainEntry(['/usr/bin/node', fakeEntryPath], fakeModuleUrl, { node: '24.14.1' })
        ).toBe(false);

        // Different entry script importing electron-main.js returns false
        expect(
            IsExecutedAsElectronMainEntry(
                ['/usr/bin/electron', '--inspect=0', resolve('/tmp/other-app/index.js')],
                fakeModuleUrl,
                electronVersions
            )
        ).toBe(false);
    });

    it('emits a self-contained CommonJS preload bundle with zero ESM imports and zero Node built-in requires', () => {
        const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
        const cjsBundlePath = resolve(pkgRoot, 'dist', 'preload', 'electron-preload.cjs');
        if (!existsSync(cjsBundlePath)) {
            return;
        }
        const bundle = readFileSync(cjsBundlePath, 'utf8');
        expect(bundle).not.toMatch(/^\s*(?:import|export)\s+/m);
        expect(bundle).toContain('require("electron")');
        expect(bundle).not.toMatch(/require\(["']node:/);
        expect(bundle).not.toMatch(/require\(["'](?:fs|os|tty|crypto|child_process)["']\)/);
    });

    it('forwards --url, --preview, and --capture-screenshot cleanly in scripts/launch-electron.mjs', async () => {
        const launcherPath = new URL('../../scripts/launch-electron.mjs', import.meta.url).href;
        const launcher: {
            ForwardDesktopLaunchArgs: (argv: readonly string[]) => string[];
            ResolveElectronCommand: (options: {
                pkgRoot?: string;
                platform?: NodeJS.Platform;
                env?: Record<string, string | undefined>;
                existsSync?: (p: string) => boolean;
                argv?: readonly string[];
            }) => { command: string; args: string[]; shell: boolean };
        } = await import(launcherPath);

        expect(
            launcher.ForwardDesktopLaunchArgs([
                '--',
                '--url',
                'http://localhost:4201',
                '--preview',
                '--capture-screenshot=/tmp/out.png',
                '--ignored-flag',
            ])
        ).toEqual(['--url=http://localhost:4201', '--preview', '--capture-screenshot=/tmp/out.png']);

        const fallbackWin = launcher.ResolveElectronCommand({
            pkgRoot: 'C:\\MJ\\packages\\DesktopApp',
            platform: 'win32',
            env: {},
            existsSync: () => false,
            argv: ['--preview', '--capture-screenshot=out.png'],
        });
        expect(fallbackWin.command).toBe('npx.cmd');
        expect(fallbackWin.args.slice(0, 2)).toEqual(['--yes', 'electron@35']);
        expect(fallbackWin.args.slice(-2)).toEqual(['--preview', '--capture-screenshot=out.png']);
        expect(fallbackWin.shell).toBe(true);

        const customBin = launcher.ResolveElectronCommand({
            pkgRoot: '/app/packages/DesktopApp',
            platform: 'darwin',
            env: { ELECTRON_BIN: '/Applications/Electron.app/Contents/MacOS/Electron' },
            existsSync: () => false,
            argv: ['--url=https://explorer.example.com'],
        });
        expect(customBin.command).toBe('/Applications/Electron.app/Contents/MacOS/Electron');
        expect(customBin.args).toEqual([
            '/app/packages/DesktopApp/dist/main/electron-main.js',
            '--url=https://explorer.example.com',
        ]);
    });

    it('fails closed in CreateElectronIpcMainHost when senderFrame is missing, null, opaque, or untrusted', async () => {
        const handleWrappers = new Map<
            string,
            (event: RawElectronIpcMainEvent, payload?: JsonValue) => Promise<JsonValue | void> | JsonValue | void
        >();
        const onWrappers = new Map<string, (event: RawElectronIpcMainEvent, payload?: JsonValue) => void>();

        const rawIpcMain: RawElectronIpcMain = {
            handle: (ch, listener) => {
                handleWrappers.set(ch, listener);
            },
            removeHandler: (ch) => {
                handleWrappers.delete(ch);
            },
            on: (ch, listener) => {
                onWrappers.set(ch, listener);
            },
            removeListener: (ch) => {
                onWrappers.delete(ch);
            },
        };

        const ipcMainHost = CreateElectronIpcMainHost(rawIpcMain);
        let handledCount = 0;
        let onCount = 0;
        ipcMainHost.Handle(DESKTOP_IPC_CHANNELS.AuthHasSession, () => {
            handledCount += 1;
            return true;
        });
        const disposeOn = ipcMainHost.On(DESKTOP_IPC_CHANNELS.WidgetEmitIntent, () => {
            onCount += 1;
        });

        const handleWrapper = handleWrappers.get(DESKTOP_IPC_CHANNELS.AuthHasSession);
        const onWrapper = onWrappers.get(DESKTOP_IPC_CHANNELS.WidgetEmitIntent);
        expect(handleWrapper).toBeDefined();
        expect(onWrapper).toBeDefined();

        // Missing senderFrame property must fail closed (CR-1)
        await expect(handleWrapper!({})).rejects.toThrow(DesktopSecurityError);
        await expect(handleWrapper!({ senderFrame: undefined })).rejects.toThrow(DesktopSecurityError);
        await expect(handleWrapper!({ senderFrame: null })).rejects.toThrow(DesktopSecurityError);
        await expect(handleWrapper!({ senderFrame: { origin: 'null' } })).rejects.toThrow(DesktopSecurityError);
        await expect(handleWrapper!({ senderFrame: { origin: 'https://evil.example.com' } })).rejects.toThrow(
            DesktopSecurityError
        );
        expect(handledCount).toBe(0);

        expect(() => onWrapper!({})).toThrow(DesktopSecurityError);
        expect(() => onWrapper!({ senderFrame: null })).toThrow(DesktopSecurityError);
        expect(onCount).toBe(0);

        // Trusted top-level app://mj-shell senderFrame succeeds
        const mainFrame = { origin: 'app://mj-shell' };
        expect(await handleWrapper!({ senderFrame: mainFrame, sender: { mainFrame } })).toBe(true);
        expect(handledCount).toBe(1);

        onWrapper!({ senderFrame: mainFrame, sender: { mainFrame } }, { IntentName: 'Ping', Payload: {} });
        expect(onCount).toBe(1);

        disposeOn();
        ipcMainHost.RemoveHandler(DESKTOP_IPC_CHANNELS.AuthHasSession);
        expect(handleWrappers.size).toBe(0);
        expect(onWrappers.size).toBe(0);
    });

    it('wraps RawElectronAutoUpdater with typed checkForUpdates, downloadUpdate, quitAndInstall, and event forwarding', async () => {
        const listeners = new Map<string, Set<(payload?: object) => void>>();
        let downloadCalls = 0;
        let quitArgs: [boolean | undefined, boolean | undefined] | null = null;
        const rawUpdater: RawElectronAutoUpdater = {
            checkForUpdates: async () => ({ updateInfo: { version: '6.4.0' } }),
            downloadUpdate: async () => {
                downloadCalls += 1;
                return ['memberjunction-6.4.0.dmg'];
            },
            quitAndInstall: (isSilent, isForceRunAfter) => {
                quitArgs = [isSilent, isForceRunAfter];
            },
            on: (event, listener) => {
                const set = listeners.get(event) ?? new Set();
                set.add(listener);
                listeners.set(event, set);
            },
            removeListener: (event, listener) => {
                listeners.get(event)?.delete(listener);
            },
        };

        const host = CreateElectronAutoUpdaterHost(rawUpdater);
        expect(await host.CheckForUpdates()).toEqual({ UpdateAvailable: true, Version: '6.4.0' });
        await host.DownloadUpdate();
        expect(downloadCalls).toBe(1);
        host.QuitAndInstall(true, false);
        expect(quitArgs).toEqual([true, false]);

        const received: Array<{ Version?: string; Percent?: number }> = [];
        const off = host.On('download-progress', (payload) => {
            received.push({ Version: payload?.Version, Percent: payload?.Progress?.Percent });
        });
        for (const l of listeners.get('download-progress') ?? []) {
            l({ version: '6.4.0', percent: 75 });
        }
        expect(received).toEqual([{ Version: '6.4.0', Percent: 75 }]);
        off();
        expect(listeners.get('download-progress')?.size).toBe(0);
    });

    it('targets the originating sender window for frameless WindowMinimize/Maximize/Close/GetState IPC calls (P2-1)', async () => {
        const h = await createIpcHarness();
        const mainWin = h.AppShell.MainWindow!;
        const tearOffWin = await h.AppShell.TearOffDashboard('dash-sales');
        const secondaryWin = await h.AppShell.OpenAdditionalWindow();

        // Maximize tear-off window via SenderWindowId -> only tearOffWin maximizes, mainWin stays untouched
        const isTearOffMax = await h.IpcMain.Invoke(DESKTOP_IPC_CHANNELS.WindowToggleMaximize, undefined, {
            SenderWindowId: tearOffWin.Id,
        });
        expect(isTearOffMax).toBe(true);
        expect(tearOffWin.IsMaximized?.()).toBe(true);
        expect(mainWin.IsMaximized?.()).toBe(false);

        const tearOffState = await h.IpcMain.Invoke(DESKTOP_IPC_CHANNELS.WindowGetState, undefined, {
            SenderWindowId: tearOffWin.Id,
        });
        expect(tearOffState).toMatchObject({ IsMaximized: true });

        // Close secondary window via SenderWindowId -> closes secondaryWin while MainWindow remains open!
        await h.IpcMain.Invoke(DESKTOP_IPC_CHANNELS.WindowClose, undefined, {
            SenderWindowId: secondaryWin.Id,
        });
        expect(secondaryWin.IsDestroyed()).toBe(true);
        expect(mainWin.IsDestroyed()).toBe(false);
        expect(h.AppShell.MainWindow).toBe(mainWin);

        // Minimize tear-off window -> only tearOffWin minimizes
        await h.IpcMain.Invoke(DESKTOP_IPC_CHANNELS.WindowMinimize, undefined, {
            SenderWindowId: tearOffWin.Id,
        });
        expect((tearOffWin as { Minimized?: boolean }).Minimized).toBe(true);
        expect((mainWin as { Minimized?: boolean }).Minimized).toBe(false);

        h.Router.Dispose();
    });

    it('targets display picker requests only to the primary shell window (never the 560x76 Mini-Bar or Tray HUD) and broadcasts dismissal (P1-4)', async () => {
        const h = await createIpcHarness();
        await h.AppShell.Start();
        await h.TrayController.ShowPopover();
        await h.MiniBarController.Show({ Active: true, Status: 'connected' });

        const mainWin = h.WindowFactory.CreatedWindows.find((w) => w.Id === h.AppShell.MainWindow!.Id)!;
        const miniWin = h.WindowFactory.CreatedWindows.find((w) => w.Id === h.MiniBarController.MiniBarWindow!.Id)!;
        const trayWin = h.WindowFactory.CreatedWindows.find((w) => w.Id === h.TrayController.PopoverWindow!.Id)!;

        const dismissedEvents: JsonValue[] = [];
        const unsubDismissed = h.Bridge.Media.OnDisplayPickerDismissed((evt) => dismissedEvents.push(evt));

        h.MediaPermissionsManager.InstallSessionHandlers();
        await h.SessionPermissions.DisplayMediaRequestHandler?.(
            { Origin: 'app://mj-shell', VideoRequested: true, AudioRequested: false },
            () => {}
        );

        const mainPickerMessages = mainWin.SentMessages.filter(
            (m) => m.Channel === DESKTOP_IPC_CHANNELS.MediaDisplayPickerRequested
        );
        expect(mainPickerMessages).toHaveLength(1);
        expect(miniWin.SentMessages.filter((m) => m.Channel === 'mj:media:display-picker-requested')).toHaveLength(0);
        expect(trayWin.SentMessages.filter((m) => m.Channel === 'mj:media:display-picker-requested')).toHaveLength(0);

        const reqPayload = mainPickerMessages[0]!.Payload as { RequestId: string };
        await h.Bridge.Media.CancelDisplaySelection(reqPayload.RequestId);
        expect(dismissedEvents).toEqual([{ RequestId: reqPayload.RequestId, Reason: 'cancelled' }]);

        // Triggering toggle-screen-share from Mini-Bar focuses/shows MainWindow
        mainWin.Hide();
        expect(mainWin.IsVisible()).toBe(false);
        await h.Bridge.Companion.SendMiniBarAction('toggle-screen-share');
        expect(mainWin.IsVisible()).toBe(true);

        unsubDismissed();
        h.Router.Dispose();
    });

    it('restricts ControlRespondConsent and ControlExecuteAction to MainWindow and requires matching LeaseId (P1-3)', async () => {
        const h = await createIpcHarness();
        const stubInputBackend: INativeDesktopInputBackend = {
            Platform: 'darwin',
            CheckAccessibilityPermission: async () => true,
            RequestAccessibilityPermission: async () => true,
            GetActiveWindowInfo: async () => ({
                AppName: 'Northstar Workspace',
                BundleId: 'com.northstar.workspace',
                WindowTitle: 'Acme Member Hub',
                IsSecureDesktop: false,
            }),
            GetAccessibilityTree: async () => ({ Role: 'AXWindow', Name: 'Acme Member Hub' }),
            CaptureScreenSnapshot: async () => 'iVBORw0KGgo=',
            GetCursorPosition: async () => ({ X: 100, Y: 100 }),
            MoveMouse: async () => undefined,
            Click: async () => undefined,
            DoubleClick: async () => undefined,
            Drag: async () => undefined,
            Scroll: async () => undefined,
            TypeText: async () => undefined,
            KeyPress: async () => undefined,
        };
        const controlManager = new DesktopControlHostManager({
            DesktopControlEnabled: true,
            Platform: 'darwin',
            InputBackend: stubInputBackend,
            WindowFactory: h.WindowFactory,
            ScreenHost: h.AppShell ? new FakeScreenHost() : new FakeScreenHost(),
            GlobalShortcutHost: new FakeGlobalShortcutHost(),
            TakeoverPollIntervalMs: 60_000,
        });
        h.Router.Dispose();
        const routerWithControl = RegisterDesktopIpcHandlers({
            IpcMain: h.IpcMain,
            AppShell: h.AppShell,
            AuthAdapter: h.AuthAdapter,
            UpdateAdapter: h.UpdateAdapter,
            NotificationManager: h.NotificationManager,
            DeepLinkRouter: h.DeepLinkRouter,
            TrayController: h.TrayController,
            PinnedWidgetsManager: h.PinnedWidgets,
            MiniBarController: h.MiniBarController,
            MediaPermissionsManager: h.MediaPermissionsManager,
            ControlManager: controlManager,
            DesktopControlEnabled: true,
        });

        try {
            const mainWinId = h.AppShell.MainWindow!.Id;
            const secondaryWin = await h.AppShell.OpenAdditionalWindow();
            expect(secondaryWin.Id).not.toBe(mainWinId);

            // Request lease -> main process mints LeaseId
            const pendingRaw = (await h.IpcMain.Invoke(DESKTOP_IPC_CHANNELS.ControlRequestLease, {
                RequestId: 'req-ipc-sec',
                SessionId: 'sess-ipc-sec',
                RequesterName: 'Northstar Ops Assistant',
                RequesterKind: 'agent',
                RequestedLevel: 'ActSupervised',
            })) as { LeaseId: string };
            expect(typeof pendingRaw.LeaseId).toBe('string');

            // Secondary window attempting to self-approve -> REJECTED!
            await expect(
                h.IpcMain.Invoke(
                    DESKTOP_IPC_CHANNELS.ControlRespondConsent,
                    {
                        RequestId: 'req-ipc-sec',
                        LeaseId: pendingRaw.LeaseId,
                        Approved: true,
                    },
                    { SenderWindowId: secondaryWin.Id, SenderOrigin: 'app://mj-shell' }
                )
            ).rejects.toThrow(/restricted to the main desktop shell (window|or active consent window)/i);

            // Unknown / missing SenderWindowId -> REJECTED!
            await expect(
                h.IpcMain.Invoke(
                    DESKTOP_IPC_CHANNELS.ControlRespondConsent,
                    {
                        RequestId: 'req-ipc-sec',
                        LeaseId: pendingRaw.LeaseId,
                        Approved: true,
                    },
                    { SenderWindowId: undefined, SenderOrigin: 'app://mj-shell' }
                )
            ).rejects.toThrow(/restricted to the main desktop shell (window|or active consent window)/i);

            // Missing or remote SenderOrigin -> REJECTED! (C1)
            await expect(
                h.IpcMain.Invoke(
                    DESKTOP_IPC_CHANNELS.ControlRespondConsent,
                    {
                        RequestId: 'req-ipc-sec',
                        LeaseId: pendingRaw.LeaseId,
                        Approved: true,
                    },
                    { SenderWindowId: mainWinId }
                )
            ).rejects.toThrow(DesktopSecurityError);

            // Main window with missing or forged LeaseId -> REJECTED!
            await expect(
                h.IpcMain.Invoke(
                    DESKTOP_IPC_CHANNELS.ControlRespondConsent,
                    {
                        RequestId: 'req-ipc-sec',
                        Approved: true,
                    },
                    { SenderWindowId: mainWinId, SenderOrigin: 'app://mj-shell' }
                )
            ).rejects.toThrow(/LeaseId/i);

            await expect(
                h.IpcMain.Invoke(
                    DESKTOP_IPC_CHANNELS.ControlRespondConsent,
                    {
                        RequestId: 'req-ipc-sec',
                        LeaseId: 'wrong-lease-id',
                        Approved: true,
                    },
                    { SenderWindowId: mainWinId, SenderOrigin: 'app://mj-shell' }
                )
            ).rejects.toThrow(/LeaseId mismatch/i);

            // Main window on bundled app://mj-shell with valid RequestId + LeaseId -> APPROVED!
            const approved = (await h.IpcMain.Invoke(
                DESKTOP_IPC_CHANNELS.ControlRespondConsent,
                {
                    RequestId: 'req-ipc-sec',
                    LeaseId: pendingRaw.LeaseId,
                    Approved: true,
                },
                { SenderWindowId: mainWinId, SenderOrigin: 'app://mj-shell' }
            )) as { Status: string };
            expect(approved.Status).toBe('active');

            // Secondary window cannot invoke ControlExecuteAction; main window can while lease is active
            await expect(
                h.IpcMain.Invoke(
                    DESKTOP_IPC_CHANNELS.ControlExecuteAction,
                    { Kind: 'snapshot' },
                    { SenderWindowId: secondaryWin.Id }
                )
            ).rejects.toThrow(/restricted to the main desktop shell (window|or active consent window)/i);

            const snapRes = (await h.IpcMain.Invoke(
                DESKTOP_IPC_CHANNELS.ControlExecuteAction,
                { Kind: 'snapshot' },
                { SenderWindowId: mainWinId }
            )) as { Allowed: boolean; Executed: boolean; ScreenshotBase64?: string };
            expect(snapRes.Allowed).toBe(true);
            expect(snapRes.Executed).toBe(true);
            expect(snapRes.ScreenshotBase64).toBe('iVBORw0KGgo=');
        } finally {
            controlManager.Dispose();
            routerWithControl.Dispose();
        }
    });

    it('enforces dynamic per-workspace IPC origins, navigation lockdown, offline fallback, context menu, and partition cleanup in electron-main.ts', async () => {
        const tmpDir = mkdtempSync(join(tmpdir(), 'mj-desktop-unify-'));
        tempDirs.push(tmpDir);

        const ipcHandlers = new Map<
            string,
            (event: RawElectronIpcMainEvent, payload?: JsonValue) => Promise<JsonValue | void> | JsonValue | void
        >();
        const openedExternalUrls: string[] = [];
        const clearedPartitions: string[] = [];
        const popupCalls: object[] = [];
        const createdWindows: MockLockdownWindow[] = [];

        class MockLockdownWindow {
            public readonly id = createdWindows.length + 1;
            public readonly LoadedUrls: string[] = [];
            public readonly SentMessages: Array<{ Channel: string; Payload?: JsonValue }> = [];
            public WindowOpenHandler?: (details: { url: string }) => { action: 'deny' | 'allow' };
            public readonly WebContentsListeners = new Map<string, Array<(...args: unknown[]) => void>>();
            public readonly webContents = {
                send: (channel: string, payload?: JsonValue) => {
                    this.SentMessages.push({ Channel: channel, Payload: payload });
                },
                capturePage: async () => ({ toPNG: () => new Uint8Array([137, 80, 78, 71]) }),
                getURL: () => this.LoadedUrls.at(-1) ?? '',
                setWindowOpenHandler: (handler: (details: { url: string }) => { action: 'deny' | 'allow' }) => {
                    this.WindowOpenHandler = handler;
                },
                on: (event: string, listener: (...args: unknown[]) => void) => {
                    const list = this.WebContentsListeners.get(event) ?? [];
                    list.push(listener);
                    this.WebContentsListeners.set(event, list);
                },
            };
            private visible = true;
            private destroyed = false;
            private bounds = { x: 0, y: 0, width: 1280, height: 820 };
            public readonly CtorOptions: object;

            constructor(opts: object) {
                this.CtorOptions = opts;
                createdWindows.push(this);
            }
            public async loadURL(url: string): Promise<void> {
                this.LoadedUrls.push(url);
            }
            public show(): void { this.visible = true; }
            public hide(): void { this.visible = false; }
            public focus(): void {}
            public close(): void { this.destroyed = true; }
            public destroy(): void { this.destroyed = true; }
            public isDestroyed(): boolean { return this.destroyed; }
            public isVisible(): boolean { return this.visible; }
            public getBounds() { return this.bounds; }
            public setBounds(b: { x: number; y: number; width: number; height: number }): void { this.bounds = b; }
            public setAlwaysOnTop(): void {}
            public on(): void {}
        }

        class MockNotification {
            public static isSupported(): boolean { return true; }
            public static Instances: MockNotification[] = [];
            private clickListener?: () => void;
            constructor() {
                MockNotification.Instances.push(this);
            }
            public show(): void {}
            public close(): void {}
            public on(event: string, listener: () => void): void {
                if (event === 'click') {
                    this.clickListener = listener;
                }
            }
            public TriggerClick(): void {
                this.clickListener?.();
            }
        }

        const mockElectron: RawElectronMainModule = {
            App: {
                getVersion: () => '6.3.0',
                getPath: () => tmpDir,
                isPackaged: false,
                getLocale: () => 'en-US',
                setAsDefaultProtocolClient: () => true,
                quit: () => undefined,
                relaunch: () => undefined,
                whenReady: async () => undefined,
                on: () => undefined,
            },
            BrowserWindow: MockLockdownWindow,
            Screen: {
                getAllDisplays: () => [
                    {
                        id: 1,
                        bounds: { x: 0, y: 0, width: 1920, height: 1080 },
                        workArea: { x: 0, y: 25, width: 1920, height: 1055 },
                        scaleFactor: 2,
                    },
                ],
                getPrimaryDisplay: () => ({
                    id: 1,
                    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
                    workArea: { x: 0, y: 25, width: 1920, height: 1055 },
                    scaleFactor: 2,
                }),
                getDisplayMatching: () => ({
                    id: 1,
                    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
                    workArea: { x: 0, y: 25, width: 1920, height: 1055 },
                    scaleFactor: 2,
                }),
            },
            Protocol: {
                registerSchemesAsPrivileged: () => undefined,
                handle: () => undefined,
            },
            SafeStorage: {
                isEncryptionAvailable: () => true,
                encryptString: (txt) => Buffer.from(txt, 'utf8'),
                decryptString: (buf) => Buffer.from(buf).toString('utf8'),
            },
            GlobalShortcut: {
                register: () => true,
                unregister: () => undefined,
                unregisterAll: () => undefined,
                isRegistered: () => true,
            },
            Menu: {
                buildFromTemplate: (template) => ({
                    popup: (opts?: { window?: object }) => {
                        popupCalls.push({ template, opts });
                    },
                }),
                setApplicationMenu: () => undefined,
            },
            Notification: MockNotification,
            IpcMain: {
                handle: (ch, listener) => {
                    ipcHandlers.set(ch, listener);
                },
                removeHandler: (ch) => {
                    ipcHandlers.delete(ch);
                },
                on: () => undefined,
            },
            Shell: {
                openExternal: async (url) => {
                    openedExternalUrls.push(url);
                },
            },
            Session: {
                fromPartition: (partition) => ({
                    clearStorageData: async () => {
                        clearedPartitions.push(partition);
                    },
                }),
            },
        };

        const optInBrandConfigPath = join(tmpDir, 'brand-optin-control.json');
        writeFileSync(
            optInBrandConfigPath,
            JSON.stringify({
                slug: 'memberjunction',
                displayName: 'MemberJunction Desktop',
                capabilities: {
                    tabs: ['home', 'chats', 'apps', 'you'],
                    desktopControlEnabled: true,
                    realtimeVoiceEnabled: true,
                },
            }),
            'utf8'
        );

        const boot = await StartDesktopElectronApp({
            Argv: ['--url=https://ws-alpha.example.com'],
            BrandConfigPath: optInBrandConfigPath,
            ElectronModule: mockElectron,
            UserDataDir: tmpDir,
        });

        try {
            const winAlpha = createdWindows[0]!;
            const alphaWebPrefs = Reflect.get(winAlpha.CtorOptions, 'webPreferences');
            expect(Reflect.get(alphaWebPrefs, 'partition')).toMatch(/^persist:ws-/);

            // setWindowOpenHandler opens safe external URLs via shell.openExternal and denies unsafe schemes
            expect(winAlpha.WindowOpenHandler?.({ url: 'https://docs.memberjunction.org' })).toEqual({ action: 'deny' });
            expect(winAlpha.WindowOpenHandler?.({ url: 'file:///etc/passwd' })).toEqual({ action: 'deny' });
            expect(winAlpha.WindowOpenHandler?.({ url: 'javascript:alert(1)' })).toEqual({ action: 'deny' });
            await Promise.resolve();
            expect(openedExternalUrls).toEqual(['https://docs.memberjunction.org']);

            // will-navigate allows bound workspace origin, blocks cross-origin and unsafe protocols
            const willNavigateListeners = winAlpha.WebContentsListeners.get('will-navigate') ?? [];
            expect(willNavigateListeners.length).toBeGreaterThan(0);

            let preventedSame = false;
            willNavigateListeners[0]!({ preventDefault: () => { preventedSame = true; } }, 'https://ws-alpha.example.com/app/crm');
            expect(preventedSame).toBe(false);

            let preventedCross = false;
            willNavigateListeners[0]!({ preventDefault: () => { preventedCross = true; } }, 'https://evil.example.com/phish');
            expect(preventedCross).toBe(true);

            let preventedLocal = false;
            willNavigateListeners[0]!({ preventDefault: () => { preventedLocal = true; } }, 'app://mj-shell/index.html');
            expect(preventedLocal).toBe(true);

            // did-fail-load loads offline.html on main-frame failure, ignores ERR_ABORTED (-3) & offline.html self-loop
            const didFailLoadListeners = winAlpha.WebContentsListeners.get('did-fail-load') ?? [];
            didFailLoadListeners[0]!({}, -3, 'ERR_ABORTED', 'https://ws-alpha.example.com', true);
            expect(winAlpha.LoadedUrls.some((u) => u.startsWith(DEFAULT_OFFLINE_SHELL_URL))).toBe(false);

            didFailLoadListeners[0]!({}, -106, 'ERR_INTERNET_DISCONNECTED', 'https://ws-alpha.example.com', true);
            expect(winAlpha.LoadedUrls.at(-1)).toBe(
                `${DEFAULT_OFFLINE_SHELL_URL}?retryUrl=${encodeURIComponent('https://ws-alpha.example.com')}`
            );

            const loadCountAfterOffline = winAlpha.LoadedUrls.length;
            didFailLoadListeners[0]!({}, -2, 'ERR_FAILED', DEFAULT_OFFLINE_SHELL_URL, true);
            expect(winAlpha.LoadedUrls.length).toBe(loadCountAfterOffline);

            // H7: Standalone security dialogs must NEVER be redirected to offline.html on did-fail-load
            for (const dialogUrl of [
                'app://mj-shell/control-consent.html',
                'app://mj-shell/screen-picker.html',
                'app://mj-shell/control-border.html',
                'app://mj-shell/control-hud.html',
            ]) {
                didFailLoadListeners[0]!({}, -2, 'ERR_FAILED', dialogUrl, true);
                expect(winAlpha.LoadedUrls.length).toBe(loadCountAfterOffline);
            }

            // context-menu triggers BuildNativeContextMenuTemplate + Menu.popup
            const contextMenuListeners = winAlpha.WebContentsListeners.get('context-menu') ?? [];
            contextMenuListeners[0]!({}, { isEditable: true, selectionText: 'hello', x: 10, y: 20 });
            expect(popupCalls).toHaveLength(1);

            // Dynamic origin binding: switching to ws-beta revokes ws-alpha's IPC access (no stale origin accumulation!)
            const wsAlpha = boot.WorkspaceRegistry!.GetActive()!;
            const wsBeta = await boot.WorkspaceRegistry!.Upsert({
                Name: 'Beta',
                ExplorerUrl: 'https://ws-beta.example.com',
                SetActive: false,
            });
            await boot.AppShell.SwitchWorkspace(wsBeta.Id);

            const handshakeHandler = ipcHandlers.get(DESKTOP_IPC_CHANNELS.ShellHandshake)!;
            const betaFrame = { origin: 'https://ws-beta.example.com' };
            expect(await handshakeHandler({ senderFrame: betaFrame, sender: { mainFrame: betaFrame } }, {})).toMatchObject({
                Accepted: true,
            });
            const alphaFrame = { origin: 'https://ws-alpha.example.com' };
            await expect(
                handshakeHandler({ senderFrame: alphaFrame, sender: { mainFrame: alphaFrame } }, {})
            ).rejects.toThrow(DesktopSecurityError);

            // Removing workspace clears its isolated Chromium session partition
            expect(await boot.AppShell.RemoveWorkspace(wsAlpha.Id)).toBe(true);
            expect(clearedPartitions).toEqual([wsAlpha.PartitionId]);

            // Clicking an OS notification focuses main window and dispatches its deep link (H4: no duplicate DeepLinkReceived)
            const activeBetaWin = createdWindows.find((w) => !w.isDestroyed() && w.LoadedUrls.some((u) => u.includes('ws-beta.example.com')))!;
            activeBetaWin.SentMessages.length = 0;
            const notifyHandler = ipcHandlers.get(DESKTOP_IPC_CHANNELS.NotifyShow)!;
            await notifyHandler(
                { senderFrame: betaFrame, sender: { mainFrame: betaFrame } },
                {
                    Title: 'Open Deal',
                    Body: 'Click to jump straight to CRM',
                    ClickDeepLinkUrl: 'mj://open/app/crm/deals/99',
                }
            );
            MockNotification.Instances.at(-1)?.TriggerClick();
            await new Promise((r) => setTimeout(r, 10));
            expect(boot.AppShell.CurrentNavigation).toMatchObject({
                Route: 'explorer',
                WebPath: '/app/crm/deals/99',
            });
            expect(
                activeBetaWin.SentMessages.some((m) => m.Channel === DESKTOP_IPC_CHANNELS.ShellNavigateEvent)
            ).toBe(true);
            expect(
                activeBetaWin.SentMessages.some((m) => m.Channel === DESKTOP_IPC_CHANNELS.DeepLinkReceived)
            ).toBe(false);

            // C1: When connected to remote Explorer, requesting desktop control presents ONLY standalone consent window (never emits ControlConsentRequested to remote Explorer)
            await boot.ControlManager.RequestControlLease({
                RequestId: 'req-main-c1',
                SessionId: 'sess-main-c1',
                RequesterName: 'Ops Agent',
                RequesterKind: 'agent',
                RequestedLevel: 'ActSupervised',
            });
            await new Promise((r) => setTimeout(r, 10));
            expect(
                activeBetaWin.SentMessages.some((m) => m.Channel === DESKTOP_IPC_CHANNELS.ControlConsentRequested)
            ).toBe(false);
            expect(
                createdWindows.some((w) => w.LoadedUrls.some((u) => u.includes('app://mj-shell/control-consent.html')))
            ).toBe(true);
        } finally {
            boot.Dispose();
        }

        // The standalone consent window closes when its request ends, also after its workspace was removed
        const bundledDataDir = mkdtempSync(join(tmpdir(), 'mj-desktop-bundled-'));
        tempDirs.push(bundledDataDir);
        const bundledBoot = await StartDesktopElectronApp({
            Argv: [],
            BrandConfigPath: optInBrandConfigPath,
            ElectronModule: mockElectron,
            UserDataDir: bundledDataDir,
        });
        try {
            const workspace = await bundledBoot.WorkspaceRegistry!.Upsert({
                Name: 'Gamma',
                ExplorerUrl: 'https://ws-gamma.example.com',
                SetActive: false,
            });
            await bundledBoot.AppShell.SwitchWorkspace(workspace.Id);
            await bundledBoot.ControlManager.RequestControlLease({
                RequestId: 'req-removed',
                SessionId: 'sess-removed',
                RequesterName: 'Ops Agent',
                RequesterKind: 'agent',
                RequestedLevel: 'ActSupervised',
            });
            await new Promise((r) => setTimeout(r, 10));
            const consentWindow = createdWindows.at(-1)!;
            expect(consentWindow.LoadedUrls[0]).toContain('app://mj-shell/control-consent.html');
            expect(consentWindow.isDestroyed()).toBe(false);

            await bundledBoot.AppShell.RemoveWorkspace(workspace.Id);
            await bundledBoot.ControlManager.RespondToConsentRequest('req-removed', false);

            expect(consentWindow.isDestroyed()).toBe(true);
        } finally {
            bundledBoot.Dispose();
        }
    });

    it('attaches media permission & display-media handlers to persist:ws-* partitions and swallows Electron 35 TypeError on display-media cancel', async () => {
        interface MockSessionRecorder extends RawElectronSessionInstance {
            PermReqAttachCount: number;
            PermCheckAttachCount: number;
            DisplayAttachCount: number;
            LastPermReqHandler:
                | ((
                      wc: { getURL?(): string; readonly mainFrame?: object | null } | null,
                      perm: string,
                      cb: (granted: boolean) => void,
                      details?: {
                          securityOrigin?: string;
                          requestingUrl?: string;
                          isMainFrame?: boolean;
                          mediaTypes?: readonly ('video' | 'audio')[];
                      }
                  ) => void)
                | null;
            LastPermCheckHandler:
                | ((
                      wc: { getURL?(): string; readonly mainFrame?: object | null } | null,
                      perm: string,
                      origin: string,
                      details?: { securityOrigin?: string; requestingUrl?: string; isMainFrame?: boolean }
                  ) => boolean)
                | null;
            LastDisplayHandler:
                | ((
                      request: {
                          frame?: {
                              origin?: string;
                              url?: string;
                              parent?: object | null;
                              top?: object | null;
                          } | null;
                          securityOrigin?: string;
                          videoRequested?: boolean;
                          audioRequested?: boolean;
                      },
                      callback: (streams: { video?: object; audio?: string }) => void
                  ) => void)
                | null;
        }

        const createSessionRecorder = (): MockSessionRecorder => {
            const rec: MockSessionRecorder = {
                PermReqAttachCount: 0,
                PermCheckAttachCount: 0,
                DisplayAttachCount: 0,
                LastPermReqHandler: null,
                LastPermCheckHandler: null,
                LastDisplayHandler: null,
                setPermissionRequestHandler: (h) => {
                    rec.PermReqAttachCount += 1;
                    rec.LastPermReqHandler = h;
                },
                setPermissionCheckHandler: (h) => {
                    rec.PermCheckAttachCount += 1;
                    rec.LastPermCheckHandler = h;
                },
                setDisplayMediaRequestHandler: (h) => {
                    rec.DisplayAttachCount += 1;
                    rec.LastDisplayHandler = h;
                },
            };
            return rec;
        };

        const defaultSession = createSessionRecorder();
        const partitionSessions = new Map<string, MockSessionRecorder>();
        const appListeners = new Map<string, Array<(...args: unknown[]) => void>>();

        const mockApp: RawElectronApp = {
            getVersion: () => '6.3.0',
            getPath: () => '/tmp',
            isPackaged: false,
            getLocale: () => 'en-US',
            setAsDefaultProtocolClient: () => true,
            quit: () => undefined,
            relaunch: () => undefined,
            whenReady: async () => undefined,
            on: (event, listener) => {
                const list = appListeners.get(event) ?? [];
                list.push(listener);
                appListeners.set(event, list);
            },
        };

        const sessionHost = CreateElectronSessionPermissionsHost(
            {
                defaultSession,
                fromPartition: (partition) => {
                    let existing = partitionSessions.get(partition);
                    if (!existing) {
                        existing = createSessionRecorder();
                        partitionSessions.set(partition, existing);
                    }
                    return existing;
                },
            },
            mockApp
        );

        const allowed = new Set<string>(['app://mj-shell', 'https://ws-media.example.com']);
        const pickerRequests: string[] = [];
        const desktopCapturer = new FakeDesktopCapturerHost();
        desktopCapturer.Sources = [
            {
                Id: 'screen:1:0',
                Name: 'Primary Display',
                DisplayId: '1',
                ThumbnailDataUrl:
                    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==',
                RawSourceHandle: { id: 'screen:1:0' },
            },
        ];
        const systemPreferences = new FakeSystemPreferencesHost();
        systemPreferences.StatusByKind = {
            microphone: 'granted',
            camera: 'granted',
            screen: 'granted',
        };
        const mediaManager = new DesktopMediaPermissionsManager({
            Platform: 'darwin',
            AllowedOrigins: allowed,
            SessionPermissionsHost: sessionHost,
            DesktopCapturerHost: desktopCapturer,
            SystemPreferencesHost: systemPreferences,
            ShellExternalHost: new FakeShellExternalHost(),
            OnDisplayPickerRequested: (req) => pickerRequests.push(req.RequestId),
        });
        mediaManager.InstallSessionHandlers();

        // 1. EnsurePartitionHandlers attaches all 3 handlers to persist:ws-<hash> and deduplicates session-created
        const wsPartitionId = 'persist:ws-deadbeef';
        sessionHost.EnsurePartitionHandlers?.(wsPartitionId);
        const wsSession = partitionSessions.get(wsPartitionId)!;
        expect(wsSession).toBeDefined();
        expect(wsSession.PermReqAttachCount).toBe(1);
        expect(wsSession.PermCheckAttachCount).toBe(1);
        expect(wsSession.DisplayAttachCount).toBe(1);

        // Emitting app 'session-created' for the same partition session must not double-attach
        for (const listener of appListeners.get('session-created') ?? []) {
            listener(wsSession);
        }
        expect(wsSession.PermReqAttachCount).toBe(1);
        expect(wsSession.DisplayAttachCount).toBe(1);

        // A brand new session emitted via 'session-created' automatically gets all 3 handlers
        const dynamicSession = createSessionRecorder();
        for (const listener of appListeners.get('session-created') ?? []) {
            listener(dynamicSession);
        }
        expect(dynamicSession.PermReqAttachCount).toBe(1);
        expect(dynamicSession.PermCheckAttachCount).toBe(1);
        expect(dynamicSession.DisplayAttachCount).toBe(1);

        // 2. Partition session permission check/request honors allowed workspace origin and rejects evil origin
        expect(
            wsSession.LastPermCheckHandler?.(null, 'media', 'https://ws-media.example.com', { isMainFrame: true })
        ).toBe(true);
        expect(
            wsSession.LastPermCheckHandler?.(null, 'media', 'https://evil.example.com', { isMainFrame: true })
        ).toBe(false);

        // 3. Electron 35 throws TypeError when callback({}) denies getDisplayMedia — verify cancel settles cleanly!
        let denyCallbackInvoked = 0;
        const electron35StrictCallback = (streams: { video?: object; audio?: string }): void => {
            if (!streams.video) {
                denyCallbackInvoked += 1;
                throw new TypeError('Video was requested, but no video stream was provided');
            }
        };

        // Untrusted subframe denial does not throw
        expect(() =>
            wsSession.LastDisplayHandler?.(
                { frame: { origin: 'https://ws-media.example.com', parent: {} }, videoRequested: true },
                electron35StrictCallback
            )
        ).not.toThrow();
        expect(denyCallbackInvoked).toBe(1);

        // Trusted workspace request -> opens picker -> user cancels via CancelDisplaySelection without throwing TypeError
        const topFrame = { origin: 'https://ws-media.example.com', parent: null };
        wsSession.LastDisplayHandler?.(
            { frame: topFrame, videoRequested: true, audioRequested: false },
            electron35StrictCallback
        );
        await new Promise((r) => setTimeout(r, 10));
        expect(pickerRequests).toHaveLength(1);

        expect(() => mediaManager.CancelDisplaySelection(pickerRequests[0]!)).not.toThrow();
        expect(denyCallbackInvoked).toBe(2);

        // Non-TypeError thrown inside callback is NOT swallowed
        const unexpectedErrorCallback = (): void => {
            throw new RangeError('Unexpected host failure');
        };
        expect(() =>
            wsSession.LastDisplayHandler?.(
                { frame: { origin: 'null', parent: null }, videoRequested: true },
                unexpectedErrorCallback
            )
        ).toThrow(RangeError);

        mediaManager.Dispose();
    });

    it('enforces C1 consent isolation, C2 workspace keychain/storage isolation, C3 picker sender guard, and H3 ShellConnectWorkspace security', async () => {
        const h = await createIpcHarness();
        const stubInputBackend: INativeDesktopInputBackend = {
            Platform: 'darwin',
            CheckAccessibilityPermission: async () => true,
            RequestAccessibilityPermission: async () => true,
            GetActiveWindowInfo: async () => ({
                AppName: 'Explorer',
                BundleId: 'com.mj.explorer',
                WindowTitle: 'Explorer',
                IsSecureDesktop: false,
            }),
            GetAccessibilityTree: async () => ({ Role: 'AXWindow', Name: 'Explorer' }),
            CaptureScreenSnapshot: async () => 'iVBORw0KGgo=',
            GetCursorPosition: async () => ({ X: 0, Y: 0 }),
            MoveMouse: async () => undefined,
            Click: async () => undefined,
            DoubleClick: async () => undefined,
            Drag: async () => undefined,
            Scroll: async () => undefined,
            TypeText: async () => undefined,
            KeyPress: async () => undefined,
        };
        const controlManager = new DesktopControlHostManager({
            DesktopControlEnabled: true,
            Platform: 'darwin',
            InputBackend: stubInputBackend,
            WindowFactory: h.WindowFactory,
            ScreenHost: new FakeScreenHost(),
            GlobalShortcutHost: new FakeGlobalShortcutHost(),
            TakeoverPollIntervalMs: 60_000,
        });

        const standaloneConsentWin = h.WindowFactory.CreateWindow({
            Title: 'Consent',
            Width: 480,
            Height: 360,
            WebPreferences: {
                ContextIsolation: true,
                NodeIntegration: false,
                Sandbox: true,
                WebSecurity: true,
                AllowRunningInsecureContent: false,
            },
        });
        const standalonePickerWin = h.WindowFactory.CreateWindow({
            Title: 'Screen Picker',
            Width: 720,
            Height: 560,
            WebPreferences: {
                ContextIsolation: true,
                NodeIntegration: false,
                Sandbox: true,
                WebSecurity: true,
                AllowRunningInsecureContent: false,
            },
        });

        h.Router.Dispose();
        const hardenedRouter = RegisterDesktopIpcHandlers({
            IpcMain: h.IpcMain,
            AppShell: h.AppShell,
            AuthAdapter: h.AuthAdapter,
            UpdateAdapter: h.UpdateAdapter,
            NotificationManager: h.NotificationManager,
            DeepLinkRouter: h.DeepLinkRouter,
            TrayController: h.TrayController,
            PinnedWidgetsManager: h.PinnedWidgets,
            MiniBarController: h.MiniBarController,
            MediaPermissionsManager: h.MediaPermissionsManager,
            ControlManager: controlManager,
            DesktopControlEnabled: true,
            GetConsentWindow: () => standaloneConsentWin,
            GetStandaloneScreenPickerWindowId: () => standalonePickerWin.Id,
        });

        try {
            const wsA = await h.WorkspaceRegistry.Upsert({
                Name: 'Tenant A',
                ExplorerUrl: 'https://tenant-a.example.com',
                SetActive: true,
            });
            const wsB = await h.WorkspaceRegistry.Upsert({
                Name: 'Tenant B',
                ExplorerUrl: 'https://tenant-b.example.com',
                SetActive: false,
            });
            await h.AppShell.SwitchWorkspace(wsA.Id);
            const remoteMainWinId = h.AppShell.MainWindow!.Id;

            // --- C1: Remote Explorer MainWindow CANNOT self-approve ADR-6 ControlRespondConsent ---
            const pendingLease = (await h.IpcMain.Invoke(DESKTOP_IPC_CHANNELS.ControlRequestLease, {
                RequestId: 'req-c1',
                SessionId: 'sess-c1',
                RequesterName: 'Agent',
                RequesterKind: 'agent',
                RequestedLevel: 'ActSupervised',
            })) as { LeaseId: string };

            // Remote origin rejected
            await expect(
                h.IpcMain.Invoke(
                    DESKTOP_IPC_CHANNELS.ControlRespondConsent,
                    { RequestId: 'req-c1', LeaseId: pendingLease.LeaseId, Approved: true },
                    { SenderWindowId: remoteMainWinId, SenderOrigin: 'https://tenant-a.example.com' }
                )
            ).rejects.toThrow(DesktopSecurityError);

            // Missing origin rejected
            await expect(
                h.IpcMain.Invoke(
                    DESKTOP_IPC_CHANNELS.ControlRespondConsent,
                    { RequestId: 'req-c1', LeaseId: pendingLease.LeaseId, Approved: true },
                    { SenderWindowId: standaloneConsentWin.Id }
                )
            ).rejects.toThrow(DesktopSecurityError);

            // MainWindow rejected even if SenderOrigin were app://mj-shell while connected to a remote workspace
            await expect(
                h.IpcMain.Invoke(
                    DESKTOP_IPC_CHANNELS.ControlRespondConsent,
                    { RequestId: 'req-c1', LeaseId: pendingLease.LeaseId, Approved: true },
                    { SenderWindowId: remoteMainWinId, SenderOrigin: 'app://mj-shell' }
                )
            ).rejects.toThrow(DesktopSecurityError);

            // ONLY standaloneConsentWin with SenderOrigin === 'app://mj-shell' succeeds!
            const approvedLease = (await h.IpcMain.Invoke(
                DESKTOP_IPC_CHANNELS.ControlRespondConsent,
                { RequestId: 'req-c1', LeaseId: pendingLease.LeaseId, Approved: true },
                { SenderWindowId: standaloneConsentWin.Id, SenderOrigin: 'app://mj-shell' }
            )) as { Status: string };
            expect(approvedLease.Status).toBe('active');

            // --- C3: MediaSelectDisplaySource & MediaCancelDisplaySelection require app://mj-shell + standalone picker window ---
            await expect(
                h.IpcMain.Invoke(
                    DESKTOP_IPC_CHANNELS.MediaSelectDisplaySource,
                    { RequestId: 'pick-1', SourceId: 'screen:1:0', IncludeAudio: false },
                    { SenderWindowId: remoteMainWinId, SenderOrigin: 'https://tenant-a.example.com' }
                )
            ).rejects.toThrow(DesktopSecurityError);

            await expect(
                h.IpcMain.Invoke(
                    DESKTOP_IPC_CHANNELS.MediaSelectDisplaySource,
                    { RequestId: 'pick-1', SourceId: 'screen:1:0', IncludeAudio: false },
                    { SenderWindowId: remoteMainWinId, SenderOrigin: 'app://mj-shell' }
                )
            ).rejects.toThrow(DesktopSecurityError);

            await expect(
                h.IpcMain.Invoke(
                    DESKTOP_IPC_CHANNELS.MediaCancelDisplaySelection,
                    'pick-1',
                    { SenderWindowId: remoteMainWinId, SenderOrigin: 'https://tenant-a.example.com' }
                )
            ).rejects.toThrow(DesktopSecurityError);

            // Standalone screen picker window on app://mj-shell is permitted
            expect(
                await h.IpcMain.Invoke(
                    DESKTOP_IPC_CHANNELS.MediaCancelDisplaySelection,
                    'pick-unknown',
                    { SenderWindowId: standalonePickerWin.Id, SenderOrigin: 'app://mj-shell' }
                )
            ).toBe(false);

            // --- C2: Cross-workspace keychain isolation & sign-out partition cleanup ---
            await h.IpcMain.Invoke(DESKTOP_IPC_CHANNELS.AuthSaveSession, {
                AccessToken: 'tok-tenant-a',
                ExpiresAtEpochMs: Date.now() + 600_000,
                Provider: 'entra',
                ServerUrl: 'https://api-a.example.com/graphql',
            });
            expect(await h.IpcMain.Invoke(DESKTOP_IPC_CHANNELS.AuthHasSession)).toBe(true);
            expect(await h.IpcMain.Invoke(DESKTOP_IPC_CHANNELS.AuthGetSession)).toMatchObject({
                AccessToken: 'tok-tenant-a',
            });

            // Switch to Tenant B -> Tenant A's token is invisible!
            await h.AppShell.SwitchWorkspace(wsB.Id);
            expect(await h.IpcMain.Invoke(DESKTOP_IPC_CHANNELS.AuthHasSession)).toBe(false);
            expect(await h.IpcMain.Invoke(DESKTOP_IPC_CHANNELS.AuthGetSession)).toBeNull();

            await h.IpcMain.Invoke(DESKTOP_IPC_CHANNELS.AuthSaveSession, {
                AccessToken: 'tok-tenant-b',
                ExpiresAtEpochMs: Date.now() + 600_000,
                Provider: 'auth0',
                ServerUrl: 'https://api-b.example.com/graphql',
            });

            // AuthClearSession in Tenant B clears Tenant B's keychain AND its partition storage, leaving Tenant A untouched
            await h.IpcMain.Invoke(DESKTOP_IPC_CHANNELS.AuthClearSession);
            expect(await h.IpcMain.Invoke(DESKTOP_IPC_CHANNELS.AuthHasSession)).toBe(false);
            expect(h.ClearedPartitions).toContain(wsB.PartitionId);
            expect(await h.AuthAdapter.GetSession(wsA.PartitionId)).toMatchObject({ AccessToken: 'tok-tenant-a' });

            // RemoveWorkspace clears BOTH partition storage and scoped keychain entry for Tenant A
            expect(await h.AppShell.RemoveWorkspace(wsA.Id)).toBe(true);
            expect(h.ClearedPartitions).toContain(wsA.PartitionId);
            expect(await h.AuthAdapter.GetSession(wsA.PartitionId)).toBeNull();

            // --- H3 / HIGH-1: ShellConnectWorkspace is strictly restricted to app://mj-shell (rejects evil, missing, AND active remote workspace origins) ---
            await expect(
                h.IpcMain.Invoke(
                    DESKTOP_IPC_CHANNELS.ShellConnectWorkspace,
                    { Url: 'https://tenant-c.example.com' },
                    { SenderOrigin: 'https://evil.example.com' }
                )
            ).rejects.toThrow(DesktopSecurityError);

            await expect(
                h.IpcMain.Invoke(
                    DESKTOP_IPC_CHANNELS.ShellConnectWorkspace,
                    { Url: 'http://127.0.0.1:9222' },
                    { SenderOrigin: 'https://tenant-b.example.com' }
                )
            ).rejects.toThrow(DesktopSecurityError);

            await expect(
                h.IpcMain.Invoke(DESKTOP_IPC_CHANNELS.ShellConnectWorkspace, { Url: 'https://tenant-c.example.com' })
            ).rejects.toThrow(DesktopSecurityError);

            const invalidUrlRes = await h.IpcMain.Invoke(
                DESKTOP_IPC_CHANNELS.ShellConnectWorkspace,
                { Url: 'http://insecure.example.com' },
                { SenderOrigin: 'app://mj-shell' }
            );
            expect(invalidUrlRes).toMatchObject({ Success: false });

            const connectedRes = await h.IpcMain.Invoke(
                DESKTOP_IPC_CHANNELS.ShellConnectWorkspace,
                { Url: 'https://tenant-c.example.com' },
                { SenderOrigin: 'app://mj-shell' }
            );
            expect(connectedRes).toMatchObject({
                Success: true,
                Workspace: { ExplorerOrigin: 'https://tenant-c.example.com', IsActive: true },
            });

            // --- Opus PR 3 P2-2: Resident settings, OS notification settings, and MarkNotificationRead reject remote Explorer origins ---
            await expect(
                h.IpcMain.Invoke(
                    DESKTOP_IPC_CHANNELS.NotifySetResidentSettings,
                    { LaunchAtLogin: true },
                    { SenderOrigin: 'https://tenant-c.example.com' }
                )
            ).rejects.toThrow(DesktopSecurityError);

            await expect(
                h.IpcMain.Invoke(
                    DESKTOP_IPC_CHANNELS.NotifyOpenOSSettings,
                    undefined,
                    { SenderOrigin: 'https://tenant-c.example.com' }
                )
            ).rejects.toThrow(DesktopSecurityError);

            await expect(
                h.IpcMain.Invoke(
                    DESKTOP_IPC_CHANNELS.CompanionMarkNotificationRead,
                    { NotificationId: 'notif-1' },
                    { SenderOrigin: 'https://tenant-c.example.com' }
                )
            ).rejects.toThrow(DesktopSecurityError);

            // Rejects malformed PausedUntilIso and clamps far-future ISO timestamps to <= 7 days
            await expect(
                h.IpcMain.Invoke(
                    DESKTOP_IPC_CHANNELS.NotifySetResidentSettings,
                    { PausedUntilIso: 'not-a-date' },
                    { SenderOrigin: 'app://mj-shell' }
                )
            ).rejects.toThrow(DesktopSecurityError);

            const clampedRes = (await h.IpcMain.Invoke(
                DESKTOP_IPC_CHANNELS.NotifySetResidentSettings,
                { PausedUntilIso: '2099-12-31T00:00:00.000Z' },
                { SenderOrigin: 'app://mj-shell' }
            )) as { PausedUntilIso: string | null };
            expect(clampedRes.PausedUntilIso).toBeTruthy();
            const deltaMs = Date.parse(clampedRes.PausedUntilIso!) - Date.now();
            expect(deltaMs).toBeLessThanOrEqual(7 * 24 * 60 * 60 * 1000 + 5_000);
        } finally {
            controlManager.Dispose();
            hardenedRouter.Dispose();
        }
    });
});
