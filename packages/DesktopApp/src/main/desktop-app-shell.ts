/**
 * @fileoverview Top-level Electron main-process shell orchestrator (`DesktopAppShell`) and
 * global shortcut manager (`DesktopShortcutManager`) for `@memberjunction/desktop-app`.
 *
 * Coordinates Option+Space / Alt+Space quick Chat + Realtime Voice summon, Card Grid
 * Dashboard tear-off multi-window lifecycle, Data Explorer record/view routing, offline
 * `app://` P7 asset protocol registration, safeStorage PKCE auth, P18 auto-updates with
 * workspace snapshot restore, OS notifications, `mj://` deep links, Tray Card Grid popover,
 * and Tier 1 Pinned Desktop Widgets.
 */

import type { JsonObject, WidgetOpenRecordRequest } from '@memberjunction/interactive-component-types';
import {
    WORKSPACE_SNAPSHOT_SCHEMA_VERSION,
    type DesktopPrimaryRoute,
    type DesktopWorkspaceSnapshot,
    type DesktopWorkspaceStateProvider,
    type ElectronUpdateHostAdapter,
    type WorkspaceWindowSnapshot,
} from '../adapters/electron-update-host-adapter.js';
import type { KeychainAuthAdapter } from '../adapters/keychain-auth-adapter.js';
import type {
    DesktopPlatform,
    DisplayBounds,
    ElectronAppHost,
    ElectronApplicationMenuHost,
    ElectronBrowserWindow,
    ElectronBrowserWindowFactory,
    ElectronGlobalShortcutHost,
    ElectronProtocolHost,
    ElectronScreenHost,
    ElectronTitleBarStyle,
} from '../contracts/electron-host.js';
import { BuildPreloadWebPreferences } from '../preload/desktop-preload-bridge.js';
import { InstallDesktopApplicationMenu } from './desktop-menu.js';
import type { DesktopRealtimeMiniBarController } from './desktop-companion-windows.js';
import type { DesktopMediaPermissionsManager } from './desktop-media-permissions.js';
import type { LocalAssetProtocolHandler } from './local-asset-protocol.js';
import {
    ExtractMjDeepLinkFromArgv,
    type DesktopDeepLinkRouter,
    type DesktopNotificationManager,
    type ParsedMjDeepLink,
} from './notifications-and-deeplinks.js';
import type { DesktopTrayController, PinnedDesktopWidgetsManager } from './tray-and-pinned-widgets.js';

/** Default Electron global accelerator for summoning Quick Chat + Realtime Voice. */
export const DEFAULT_QUICK_SUMMON_ACCELERATOR = 'Alt+Space';

const DEFAULT_MAIN_WINDOW_WIDTH = 1280; // Standard desktop shell initial width in DIP
const DEFAULT_MAIN_WINDOW_HEIGHT = 820; // Standard desktop shell initial height in DIP
const DEFAULT_MAIN_WINDOW_MIN_WIDTH = 900; // Minimum responsive shell width for 3-pane desktop layout
const DEFAULT_MAIN_WINDOW_MIN_HEIGHT = 600; // Minimum responsive shell height
const DEFAULT_TEAR_OFF_WIDTH = 1040; // Default width for torn-off Card Grid Dashboard windows
const DEFAULT_TEAR_OFF_HEIGHT = 740; // Default height for torn-off Card Grid Dashboard windows
const DEFAULT_QUICK_SUMMON_WIDTH = 640; // Compact floating Chat + Realtime Voice summon palette width
const DEFAULT_QUICK_SUMMON_HEIGHT = 480; // Compact floating Chat + Realtime Voice summon palette height

/** Current navigation target tracked by the main desktop shell window. */
export interface DesktopNavigationState {
    Route: DesktopPrimaryRoute;
    ChatConversationId?: string;
    DashboardId?: string;
    EntityName?: string;
    RecordKey?: string;
    ApprovalId?: string;
    AppSlug?: string;
    VoiceSessionActive?: boolean;
    PromptText?: string;
    AgentId?: string;
    AgentName?: string;
}

/** Payload submitted from the Quick Summon spotlight overlay. */
export interface QuickSummonSubmitPayload {
    readonly PromptText?: string;
    readonly AgentId?: string;
    readonly AgentName?: string;
    readonly StartVoice?: boolean;
    readonly ConversationId?: string;
    readonly EntityName?: string;
    readonly RecordKey?: string;
    readonly Route?: DesktopPrimaryRoute;
}

/** Options for tearing off a Card Grid Dashboard into an independent native window. */
export interface TearOffDashboardOptions {
    readonly Title?: string;
    readonly Bounds?: DisplayBounds;
}

/** Configuration options for {@link DesktopShortcutManager}. */
export interface DesktopShortcutManagerOptions {
    readonly GlobalShortcutHost: ElectronGlobalShortcutHost;
    readonly Platform: DesktopPlatform;
    readonly Accelerator?: string;
    readonly OnQuickSummon: () => Promise<void> | void;
}

/**
 * Registers and manages the global `Option+Space` (macOS) / `Alt+Space` (Windows/Linux)
 * keyboard shortcut for instant Chat + Realtime Voice summoning.
 */
export class DesktopShortcutManager {
    private readonly globalShortcutHost: ElectronGlobalShortcutHost;
    private readonly platform: DesktopPlatform;
    private readonly accelerator: string;
    private readonly onQuickSummon: () => Promise<void> | void;
    private registered = false;

    constructor(options: DesktopShortcutManagerOptions) {
        this.globalShortcutHost = options.GlobalShortcutHost;
        this.platform = options.Platform;
        this.accelerator = options.Accelerator ?? DEFAULT_QUICK_SUMMON_ACCELERATOR;
        this.onQuickSummon = options.OnQuickSummon;
    }

    /** Human-readable shortcut label tailored to the active desktop OS (`Option+Space` vs `Alt+Space`). */
    public get DisplayLabel(): string {
        return this.platform === 'darwin' ? 'Option+Space' : 'Alt+Space';
    }

    /** Returns `true` when the global summon accelerator is actively registered. */
    public get IsRegistered(): boolean {
        return this.registered;
    }

    /** Registers the global shortcut with Electron `globalShortcut`. */
    public Register(): boolean {
        this.registered = this.globalShortcutHost.Register(this.accelerator, () => {
            void this.onQuickSummon();
        });
        return this.registered;
    }

    /** Unregisters the global summon shortcut cleanly. */
    public Dispose(): void {
        if (this.registered) {
            this.globalShortcutHost.Unregister(this.accelerator);
            this.registered = false;
        }
    }
}

/** Dependency bundle wiring {@link DesktopAppShell}. */
export interface DesktopAppShellOptions {
    readonly AppHost: ElectronAppHost;
    readonly WindowFactory: ElectronBrowserWindowFactory;
    readonly ScreenHost: ElectronScreenHost;
    readonly ProtocolHost: ElectronProtocolHost;
    readonly AssetProtocol: LocalAssetProtocolHandler;
    readonly AuthAdapter?: KeychainAuthAdapter;
    readonly UpdateAdapter?: ElectronUpdateHostAdapter;
    readonly ShortcutManager?: DesktopShortcutManager;
    readonly NotificationManager?: DesktopNotificationManager;
    readonly DeepLinkRouter?: DesktopDeepLinkRouter;
    readonly TrayController?: DesktopTrayController;
    readonly PinnedWidgetsManager?: PinnedDesktopWidgetsManager;
    readonly MiniBarController?: DesktopRealtimeMiniBarController;
    readonly MediaPermissionsManager?: DesktopMediaPermissionsManager;
    readonly MenuHost?: ElectronApplicationMenuHost;
    readonly PreloadScriptPath?: string;
    readonly MainShellUrl?: string;
    readonly QuickSummonUrl?: string;
    readonly OnNavigationChanged?: (state: DesktopNavigationState) => void;
    readonly OnRecordOpened?: (request: WidgetOpenRecordRequest) => void;
    readonly OnOpenExternalUrl?: (url: string) => Promise<boolean> | void;
}

/**
 * Primary desktop shell orchestrator for Windows, macOS, and Linux.
 */
export class DesktopAppShell implements DesktopWorkspaceStateProvider {
    private readonly appHost: ElectronAppHost;
    private readonly windowFactory: ElectronBrowserWindowFactory;
    private readonly screenHost: ElectronScreenHost;
    private readonly protocolHost: ElectronProtocolHost;
    private readonly assetProtocol: LocalAssetProtocolHandler;
    private readonly preloadScriptPath?: string;
    private readonly mainShellUrl: string;
    private readonly quickSummonUrl: string;
    private readonly onNavigationChanged?: (state: DesktopNavigationState) => void;
    private readonly onRecordOpened?: (request: WidgetOpenRecordRequest) => void;
    private readonly onOpenExternalUrl?: (url: string) => Promise<boolean> | void;

    private readonly authAdapter?: KeychainAuthAdapter;
    private readonly updateAdapter?: ElectronUpdateHostAdapter;
    private readonly shortcutManager?: DesktopShortcutManager;
    private readonly notificationManager?: DesktopNotificationManager;
    private readonly deepLinkRouter?: DesktopDeepLinkRouter;
    private readonly trayController?: DesktopTrayController;
    private readonly pinnedWidgetsManager?: PinnedDesktopWidgetsManager;
    private readonly miniBarController?: DesktopRealtimeMiniBarController;
    private readonly mediaPermissionsManager?: DesktopMediaPermissionsManager;
    private readonly menuHost?: ElectronApplicationMenuHost;

    private mainWindow: ElectronBrowserWindow | null = null;
    private mainWindowPending: Promise<ElectronBrowserWindow> | null = null;
    private pendingMainWindow: ElectronBrowserWindow | null = null;
    private quickSummonWindow: ElectronBrowserWindow | null = null;
    private quickSummonPending: Promise<ElectronBrowserWindow> | null = null;
    private pendingQuickSummonWindow: ElectronBrowserWindow | null = null;
    private readonly tornOffDashboards = new Map<string, ElectronBrowserWindow>();
    private readonly pendingTearOffDashboards = new Map<string, Promise<ElectronBrowserWindow>>();
    private readonly pendingTearOffWindows = new Map<string, ElectronBrowserWindow>();
    private readonly secondaryWindows = new Set<ElectronBrowserWindow>();
    private readonly pendingSecondaryWindows = new Set<ElectronBrowserWindow>();
    private readonly appUnsubscribers: Array<() => void> = [];

    private navigationState: DesktopNavigationState = { Route: 'chat' };
    private initialized = false;
    private disposed = false;

    constructor(options: DesktopAppShellOptions) {
        this.appHost = options.AppHost;
        this.windowFactory = options.WindowFactory;
        this.screenHost = options.ScreenHost;
        this.protocolHost = options.ProtocolHost;
        this.assetProtocol = options.AssetProtocol;
        this.authAdapter = options.AuthAdapter;
        this.updateAdapter = options.UpdateAdapter;
        this.shortcutManager = options.ShortcutManager;
        this.notificationManager = options.NotificationManager;
        this.deepLinkRouter = options.DeepLinkRouter;
        this.trayController = options.TrayController;
        this.pinnedWidgetsManager = options.PinnedWidgetsManager;
        this.miniBarController = options.MiniBarController;
        this.mediaPermissionsManager = options.MediaPermissionsManager;
        this.menuHost = options.MenuHost;
        this.preloadScriptPath = options.PreloadScriptPath;
        this.mainShellUrl = options.MainShellUrl ?? 'app://mj-shell/index.html';
        this.quickSummonUrl = options.QuickSummonUrl ?? 'app://mj-shell/quick-summon.html';
        this.onNavigationChanged = options.OnNavigationChanged;
        this.onRecordOpened = options.OnRecordOpened;
        this.onOpenExternalUrl = options.OnOpenExternalUrl;
    }

    /** Returns the current main-window navigation state (`chat`, `dashboards`, or `explorer`). */
    public get CurrentNavigation(): DesktopNavigationState {
        return { ...this.navigationState };
    }

    /** Returns all open torn-off Card Grid Dashboard windows keyed by `dashboardId`. */
    public get OpenDashboardWindows(): ReadonlyMap<string, ElectronBrowserWindow> {
        return this.tornOffDashboards;
    }

    /** Returns all open additional workspace windows spawned via `Cmd/Ctrl+N`. */
    public get SecondaryWindows(): ReadonlySet<ElectronBrowserWindow> {
        return this.secondaryWindows;
    }

    /** Returns the primary {@link ElectronBrowserWindow}, if created and alive. */
    public get MainWindow(): ElectronBrowserWindow | null {
        return this.mainWindow && !this.mainWindow.IsDestroyed() ? this.mainWindow : null;
    }

    /** Returns the quick summon Chat + Realtime Voice window, if created and alive. */
    public get QuickSummonWindow(): ElectronBrowserWindow | null {
        return this.quickSummonWindow && !this.quickSummonWindow.IsDestroyed() ? this.quickSummonWindow : null;
    }

    /** Returns the tray popover window, if created and alive. */
    public get TrayPopoverWindow(): ElectronBrowserWindow | null {
        return this.trayController?.PopoverWindow ?? null;
    }

    /** Returns the floating realtime mini-bar window, if created and alive. */
    public get MiniBarWindow(): ElectronBrowserWindow | null {
        return this.miniBarController?.MiniBarWindow ?? null;
    }

    /** Looks up any live desktop window owned by this shell by its Electron window ID. */
    public FindWindowById(windowId: number): ElectronBrowserWindow | null {
        if (this.mainWindow && !this.mainWindow.IsDestroyed() && this.mainWindow.Id === windowId) {
            return this.mainWindow;
        }
        if (this.quickSummonWindow && !this.quickSummonWindow.IsDestroyed() && this.quickSummonWindow.Id === windowId) {
            return this.quickSummonWindow;
        }
        const trayWin = this.TrayPopoverWindow;
        if (trayWin && trayWin.Id === windowId) {
            return trayWin;
        }
        const miniBarWin = this.MiniBarWindow;
        if (miniBarWin && miniBarWin.Id === windowId) {
            return miniBarWin;
        }
        for (const win of this.tornOffDashboards.values()) {
            if (!win.IsDestroyed() && win.Id === windowId) {
                return win;
            }
        }
        for (const win of this.secondaryWindows) {
            if (!win.IsDestroyed() && win.Id === windowId) {
                return win;
            }
        }
        return null;
    }

    /**
     * Boots the Electron shell: attaches offline `app://` protocol handling, creates or restores
     * the main window and pending post-update workspace state, registers shortcuts, tray, deep
     * links, and restores Tier 1 Pinned Desktop Widgets.
     */
    public async Start(): Promise<void> {
        if (this.initialized || this.disposed) {
            return;
        }
        await this.appHost.WhenReady();
        if (this.disposed) {
            return;
        }
        this.assetProtocol.AttachToProtocol(this.protocolHost);
        this.mediaPermissionsManager?.InstallSessionHandlers();

        this.appUnsubscribers.push(
            this.appHost.On('activate', () => {
                void this.EnsureMainWindow();
            }),
            this.appHost.On('second-instance', (payload) => {
                const activeSchemes = this.deepLinkRouter ? [this.deepLinkRouter.ProtocolScheme] : undefined;
                const hasDeepLink = payload?.Argv ? ExtractMjDeepLinkFromArgv(payload.Argv, activeSchemes) !== null : false;
                if (!hasDeepLink) {
                    void this.EnsureMainWindow();
                }
            }),
            this.appHost.On('will-quit', () => {
                this.Dispose();
            })
        );

        const restored = await this.updateAdapter?.RestorePendingWorkspaceSnapshot();
        if (!restored) {
            await this.EnsureMainWindow();
        }

        this.shortcutManager?.Register();
        this.deepLinkRouter?.Register();
        this.trayController?.Initialize();
        this.installNativeApplicationMenu();
        await this.pinnedWidgetsManager?.RestorePinnedWidgets();

        if (this.authAdapter) {
            await this.authAdapter.IsAuthenticated();
        }
        this.initialized = true;
    }

    /** Creates or focuses the primary MemberJunction Desktop window with custom titlebar style. */
    public async EnsureMainWindow(bounds?: DisplayBounds, initialHash?: string): Promise<ElectronBrowserWindow> {
        if (this.disposed) {
            throw new Error('DesktopAppShell has been disposed.');
        }
        if (this.mainWindow && !this.mainWindow.IsDestroyed()) {
            this.mainWindow.Show();
            this.mainWindow.Focus();
            return this.mainWindow;
        }
        if (this.mainWindowPending) {
            return this.mainWindowPending;
        }

        const pending = this.createMainWindow(bounds, initialHash);
        this.mainWindowPending = pending;
        try {
            return await pending;
        } finally {
            if (this.mainWindowPending === pending) {
                this.mainWindowPending = null;
            }
        }
    }

    private async createMainWindow(bounds?: DisplayBounds, initialHash?: string): Promise<ElectronBrowserWindow> {
        const primaryWorkArea = this.screenHost.GetPrimaryDisplay().WorkArea;
        const width = bounds?.Width ?? DEFAULT_MAIN_WINDOW_WIDTH;
        const height = bounds?.Height ?? DEFAULT_MAIN_WINDOW_HEIGHT;
        const x = bounds?.X ?? Math.round(primaryWorkArea.X + (primaryWorkArea.Width - width) / 2);
        const y = bounds?.Y ?? Math.round(primaryWorkArea.Y + (primaryWorkArea.Height - height) / 2);

        const isMac = this.appHost.GetPlatform() === 'darwin';
        const titleBarStyle: ElectronTitleBarStyle = isMac ? 'hiddenInset' : 'hidden';

        const win = this.windowFactory.CreateWindow({
            Title: 'MemberJunction',
            Width: width,
            Height: height,
            X: x,
            Y: y,
            MinWidth: DEFAULT_MAIN_WINDOW_MIN_WIDTH,
            MinHeight: DEFAULT_MAIN_WINDOW_MIN_HEIGHT,
            Frame: false,
            TitleBarStyle: titleBarStyle,
            ...(isMac ? { TrafficLightPosition: { X: 14, Y: 12 } } : {}),
            Show: true,
            WebPreferences: BuildPreloadWebPreferences(this.preloadScriptPath),
        });
        this.pendingMainWindow = win;
        win.On('closed', () => {
            if (this.mainWindow === win) {
                this.mainWindow = null;
            }
            if (this.pendingMainWindow === win) {
                this.pendingMainWindow = null;
            }
        });
        const baseShellUrl = this.mainShellUrl.split('#')[0];
        const targetUrl = initialHash ? `${baseShellUrl}${initialHash}` : this.mainShellUrl;
        try {
            await win.LoadURL(targetUrl);
        } catch (err) {
            if (this.pendingMainWindow === win) {
                this.pendingMainWindow = null;
            }
            if (!win.IsDestroyed()) {
                win.Destroy();
            }
            throw err;
        }
        if (this.pendingMainWindow === win) {
            this.pendingMainWindow = null;
        }
        if (this.disposed || win.IsDestroyed()) {
            if (!win.IsDestroyed()) {
                win.Destroy();
            }
            return win;
        }
        this.mainWindow = win;
        win.Show();
        win.Focus();
        return win;
    }

    /**
     * Toggles or opens the floating Quick Summon palette (`Option+Space` / `Alt+Space`) for
     * instant Chat and Realtime Voice interaction.
     */
    public async ToggleQuickSummon(voiceSessionActive: boolean = true): Promise<ElectronBrowserWindow> {
        if (this.disposed) {
            throw new Error('DesktopAppShell has been disposed.');
        }
        if (this.quickSummonWindow && !this.quickSummonWindow.IsDestroyed() && this.quickSummonWindow.IsVisible()) {
            this.quickSummonWindow.Hide();
            return this.quickSummonWindow;
        }
        let win: ElectronBrowserWindow;
        if (this.quickSummonWindow && !this.quickSummonWindow.IsDestroyed()) {
            win = this.quickSummonWindow;
        } else if (this.quickSummonPending) {
            win = await this.quickSummonPending;
        } else {
            const pending = this.createQuickSummonWindow();
            this.quickSummonPending = pending;
            try {
                win = await pending;
            } finally {
                if (this.quickSummonPending === pending) {
                    this.quickSummonPending = null;
                }
            }
        }
        if (this.disposed || win.IsDestroyed()) {
            return win;
        }
        this.navigationState = {
            ...this.navigationState,
            VoiceSessionActive: voiceSessionActive,
        };
        const summonPayload: JsonObject = {
            VoiceSessionActive: voiceSessionActive,
        };
        win.Send('mj:shell:quick-summon', summonPayload);
        win.Send('mj:companion:quick-summon-event', summonPayload);
        win.Show();
        win.Focus();
        return win;
    }

    private async createQuickSummonWindow(): Promise<ElectronBrowserWindow> {
        const work = this.screenHost.GetPrimaryDisplay().WorkArea;
        const win = this.windowFactory.CreateWindow({
            Title: 'MemberJunction Quick Chat & Voice',
            Width: DEFAULT_QUICK_SUMMON_WIDTH,
            Height: DEFAULT_QUICK_SUMMON_HEIGHT,
            X: Math.round(work.X + (work.Width - DEFAULT_QUICK_SUMMON_WIDTH) / 2),
            Y: Math.round(work.Y + Math.max(48, (work.Height - DEFAULT_QUICK_SUMMON_HEIGHT) / 3)),
            Frame: false,
            Transparent: true,
            AlwaysOnTop: true,
            AlwaysOnTopLevel: 'floating',
            SkipTaskbar: true,
            Resizable: false,
            Show: true,
            WebPreferences: BuildPreloadWebPreferences(this.preloadScriptPath),
        });
        this.pendingQuickSummonWindow = win;
        win.On('blur', () => {
            this.HideQuickSummon();
        });
        win.On('closed', () => {
            if (this.quickSummonWindow === win) {
                this.quickSummonWindow = null;
            }
            if (this.pendingQuickSummonWindow === win) {
                this.pendingQuickSummonWindow = null;
            }
        });
        try {
            await win.LoadURL(this.quickSummonUrl);
        } catch (err) {
            if (this.pendingQuickSummonWindow === win) {
                this.pendingQuickSummonWindow = null;
            }
            if (!win.IsDestroyed()) {
                win.Destroy();
            }
            throw err;
        }
        if (this.pendingQuickSummonWindow === win) {
            this.pendingQuickSummonWindow = null;
        }
        if (this.disposed || win.IsDestroyed()) {
            if (!win.IsDestroyed()) {
                win.Destroy();
            }
            return win;
        }
        this.quickSummonWindow = win;
        return win;
    }

    /** Hides the floating Quick Summon overlay cleanly (invoked on `Escape`, blur, or submission). */
    public HideQuickSummon(): void {
        if (this.quickSummonWindow && !this.quickSummonWindow.IsDestroyed() && this.quickSummonWindow.IsVisible()) {
            this.quickSummonWindow.Hide();
        }
    }

    /**
     * Handles a Quick Summon submission (prompt, 1-click voice talk, or recent thread/record jump),
     * dismissing Quick Summon and routing the Main Window accordingly.
     */
    public async SubmitQuickSummon(payload: QuickSummonSubmitPayload): Promise<void> {
        this.HideQuickSummon();
        if (payload.StartVoice) {
            await this.StartVoiceCall({
                AgentId: payload.AgentId,
                AgentName: payload.AgentName,
            });
            return;
        }
        if (payload.EntityName) {
            await this.NavigateMain({
                Route: 'explorer',
                EntityName: payload.EntityName,
                RecordKey: payload.RecordKey,
            });
            return;
        }
        await this.NavigateMain({
            Route: payload.Route ?? 'chat',
            ChatConversationId: payload.ConversationId,
            PromptText: payload.PromptText,
            AgentId: payload.AgentId,
            AgentName: payload.AgentName,
        });
    }

    /**
     * Launches a 1-click realtime agent voice session from Quick Summon, Tray, or Main Window,
     * navigating the main window to LiveKit and displaying the Floating Realtime Mini-Bar when
     * the workspace is connected. When unauthenticated, focuses the Connect screen instead of
     * opening an orphaned "Connecting..." Mini-Bar.
     */
    public async StartVoiceCall(options: { readonly AgentId?: string; readonly AgentName?: string } = {}): Promise<void> {
        this.HideQuickSummon();
        this.trayController?.HidePopover();
        const summary = this.miniBarController?.CompanionSummary;
        const isConnected = summary?.ConnectionStatus === 'connected';
        const resolvedAgentId = options.AgentId ?? summary?.SelectedAgentId;
        const resolvedAgentName = options.AgentName ?? summary?.SelectedAgentName ?? 'MemberJunction Agent';

        await this.NavigateMain({
            Route: 'chat',
            VoiceSessionActive: true,
            ...(resolvedAgentId ? { AgentId: resolvedAgentId } : {}),
            AgentName: resolvedAgentName,
        });

        if (!isConnected) {
            return;
        }

        await this.miniBarController?.Show({
            Active: true,
            Status: 'connecting',
            AgentName: resolvedAgentName,
            MicrophoneEnabled: true,
            StartedAtEpochMs: Date.now(),
        });
    }

    /** Quits the desktop application cleanly (triggered from Tray Popover or native menu). */
    public QuitApp(): void {
        this.appHost.Quit();
    }

    /** Navigates the main desktop window between `chat`, `dashboards`, and `explorer`. */
    public async NavigateMain(
        nextState: DesktopNavigationState,
        options?: { readonly SkipMainWindowEmit?: boolean }
    ): Promise<void> {
        if (options?.SkipMainWindowEmit) {
            this.navigationState = { ...nextState };
            this.onNavigationChanged?.(this.CurrentNavigation);
            return;
        }
        const win = await this.EnsureMainWindow();
        if (this.disposed || win.IsDestroyed()) {
            return;
        }
        this.navigationState = { ...nextState };
        const serialized = serializeNavigationState(this.navigationState);
        win.Send('mj:shell:navigate', serialized);
        win.Send('mj:shell:navigate-event', serialized);
        this.onNavigationChanged?.(this.CurrentNavigation);
    }

    /** Spawns an additional independent MemberJunction Desktop workspace window (`Cmd/Ctrl+N`). */
    public async OpenAdditionalWindow(): Promise<ElectronBrowserWindow> {
        if (this.disposed) {
            throw new Error('DesktopAppShell has been disposed.');
        }
        const primary = this.screenHost.GetPrimaryDisplay().WorkArea;
        const offset = (this.secondaryWindows.size + 1) * 28;
        const isMac = this.appHost.GetPlatform() === 'darwin';
        const win = this.windowFactory.CreateWindow({
            Title: 'MemberJunction',
            Width: DEFAULT_MAIN_WINDOW_WIDTH,
            Height: DEFAULT_MAIN_WINDOW_HEIGHT,
            X: Math.round(primary.X + (primary.Width - DEFAULT_MAIN_WINDOW_WIDTH) / 2 + offset),
            Y: Math.round(primary.Y + (primary.Height - DEFAULT_MAIN_WINDOW_HEIGHT) / 2 + offset),
            MinWidth: DEFAULT_MAIN_WINDOW_MIN_WIDTH,
            MinHeight: DEFAULT_MAIN_WINDOW_MIN_HEIGHT,
            Frame: false,
            TitleBarStyle: isMac ? 'hiddenInset' : 'hidden',
            ...(isMac ? { TrafficLightPosition: { X: 14, Y: 12 } } : {}),
            Show: true,
            WebPreferences: BuildPreloadWebPreferences(this.preloadScriptPath),
        });
        this.pendingSecondaryWindows.add(win);
        win.On('closed', () => {
            this.secondaryWindows.delete(win);
            this.pendingSecondaryWindows.delete(win);
        });
        try {
            await win.LoadURL(this.mainShellUrl);
        } catch (err) {
            this.pendingSecondaryWindows.delete(win);
            if (!win.IsDestroyed()) {
                win.Destroy();
            }
            throw err;
        }
        this.pendingSecondaryWindows.delete(win);
        if (this.disposed || win.IsDestroyed()) {
            if (!win.IsDestroyed()) {
                win.Destroy();
            }
            return win;
        }
        this.secondaryWindows.add(win);
        win.Show();
        win.Focus();
        return win;
    }

    /** Minimizes the target desktop window (or the primary window when `windowId` is omitted). */
    public MinimizeMainWindow(windowId?: number): void {
        this.resolveTargetWindow(windowId)?.Minimize?.();
    }

    /** Toggles maximize/restore on the target desktop window and returns the resulting state. */
    public ToggleMaximizeMainWindow(windowId?: number): boolean {
        const win = this.resolveTargetWindow(windowId);
        if (!win) {
            return false;
        }
        if (win.IsMaximized?.()) {
            win.Unmaximize?.();
            return false;
        }
        win.Maximize?.();
        return true;
    }

    /** Closes the target desktop window (or the primary window when `windowId` is omitted). */
    public CloseMainWindow(windowId?: number): void {
        this.resolveTargetWindow(windowId)?.Close();
    }

    /** Returns the current maximize/fullscreen/platform state of the target desktop window. */
    public GetMainWindowState(windowId?: number): { IsMaximized: boolean; IsFullScreen: boolean; Platform: DesktopPlatform } {
        const win = this.resolveTargetWindow(windowId);
        return {
            IsMaximized: win?.IsMaximized?.() ?? false,
            IsFullScreen: win?.IsFullScreen?.() ?? false,
            Platform: this.appHost.GetPlatform(),
        };
    }

    private resolveTargetWindow(windowId?: number): ElectronBrowserWindow | null {
        if (windowId !== undefined) {
            return this.FindWindowById(windowId);
        }
        return this.MainWindow;
    }

    /**
     * Tears off a Card Grid Dashboard into its own dedicated multi-window Electron instance,
     * or focuses it if already torn off.
     */
    public async TearOffDashboard(
        dashboardId: string,
        options: TearOffDashboardOptions = {}
    ): Promise<ElectronBrowserWindow> {
        if (this.disposed) {
            throw new Error('DesktopAppShell has been disposed.');
        }
        const trimmedId = dashboardId.trim();
        if (!trimmedId) {
            throw new Error('TearOffDashboard requires a non-empty dashboardId.');
        }
        const existing = this.tornOffDashboards.get(trimmedId);
        if (existing && !existing.IsDestroyed()) {
            existing.Show();
            existing.Focus();
            return existing;
        }
        const inFlight = this.pendingTearOffDashboards.get(trimmedId);
        if (inFlight) {
            return inFlight;
        }

        const pending = this.createTearOffDashboardWindow(trimmedId, options);
        this.pendingTearOffDashboards.set(trimmedId, pending);
        try {
            return await pending;
        } finally {
            if (this.pendingTearOffDashboards.get(trimmedId) === pending) {
                this.pendingTearOffDashboards.delete(trimmedId);
            }
        }
    }

    private async createTearOffDashboardWindow(
        trimmedId: string,
        options: TearOffDashboardOptions
    ): Promise<ElectronBrowserWindow> {
        const primary = this.screenHost.GetPrimaryDisplay().WorkArea;
        const width = options.Bounds?.Width ?? DEFAULT_TEAR_OFF_WIDTH;
        const height = options.Bounds?.Height ?? DEFAULT_TEAR_OFF_HEIGHT;
        const x = options.Bounds?.X ?? Math.round(primary.X + (primary.Width - width) / 2);
        const y = options.Bounds?.Y ?? Math.round(primary.Y + (primary.Height - height) / 2);

        const isMac = this.appHost.GetPlatform() === 'darwin';
        const win = this.windowFactory.CreateWindow({
            Title: options.Title ?? `Dashboard · ${trimmedId}`,
            Width: width,
            Height: height,
            X: x,
            Y: y,
            Frame: false,
            TitleBarStyle: isMac ? 'hiddenInset' : 'hidden',
            ...(isMac ? { TrafficLightPosition: { X: 14, Y: 12 } } : {}),
            Show: true,
            WebPreferences: BuildPreloadWebPreferences(this.preloadScriptPath),
        });
        this.pendingTearOffWindows.set(trimmedId, win);
        win.On('closed', () => {
            if (this.tornOffDashboards.get(trimmedId) === win) {
                this.tornOffDashboards.delete(trimmedId);
            }
            if (this.pendingTearOffWindows.get(trimmedId) === win) {
                this.pendingTearOffWindows.delete(trimmedId);
            }
        });
        try {
            await win.LoadURL(`${this.mainShellUrl}#/tearoff/dashboard/${encodeURIComponent(trimmedId)}`);
        } catch (err) {
            if (this.pendingTearOffWindows.get(trimmedId) === win) {
                this.pendingTearOffWindows.delete(trimmedId);
            }
            if (!win.IsDestroyed()) {
                win.Destroy();
            }
            throw err;
        }
        if (this.pendingTearOffWindows.get(trimmedId) === win) {
            this.pendingTearOffWindows.delete(trimmedId);
        }
        if (this.disposed || win.IsDestroyed()) {
            if (!win.IsDestroyed()) {
                win.Destroy();
            }
            return win;
        }
        this.tornOffDashboards.set(trimmedId, win);
        win.Show();
        win.Focus();
        return win;
    }

    /**
     * Routes an upward `RecordOpenRequested` intent (from Tray, Pinned Widget, or ComponentSpec)
     * into the focused main window's Data Explorer record view.
     */
    public async OpenRecord(request: WidgetOpenRecordRequest): Promise<void> {
        const recordKey = formatRecordKey(request.primaryKey);
        await this.NavigateMain({
            Route: 'explorer',
            EntityName: request.entityName,
            RecordKey: recordKey,
        });
        this.onRecordOpened?.(request);
    }

    /** Routes a parsed `mj://` deep link (`chat`, `dashboard`, `record`, `approval`, `notetaker`) into the shell. */
    public async HandleDeepLink(link: ParsedMjDeepLink): Promise<void> {
        switch (link.Kind) {
            case 'chat':
                await this.NavigateMain({ Route: 'chat', ChatConversationId: link.ConversationId });
                return;
            case 'dashboard':
                if (link.TearOff) {
                    await this.TearOffDashboard(link.DashboardId);
                    return;
                }
                await this.NavigateMain({ Route: 'dashboards', DashboardId: link.DashboardId });
                return;
            case 'record':
                await this.NavigateMain({
                    Route: 'explorer',
                    EntityName: link.EntityName,
                    RecordKey: link.RecordId,
                });
                return;
            case 'app':
                await this.NavigateMain({
                    Route: 'explorer',
                    AppSlug: link.AppSlug,
                });
                return;
            case 'approval':
                await this.NavigateMain({
                    Route: 'explorer',
                    EntityName: 'MJ: Approvals',
                    RecordKey: link.ApprovalId,
                    ApprovalId: link.ApprovalId,
                });
                return;
            case 'notetaker':
                await this.NavigateMain({
                    Route: 'explorer',
                    EntityName: 'MJ: Notetaker Sessions',
                    RecordKey: link.SessionId,
                });
                return;
            case 'auth':
                // OAuth PKCE callbacks are exchanged exclusively in main-process KeychainAuthAdapter.
                return;
        }
    }

    /** Captures open main window, torn-off Dashboards, and pinned widget bounds for restart restore. */
    public CaptureWorkspaceSnapshot(): DesktopWorkspaceSnapshot {
        const windows: WorkspaceWindowSnapshot[] = [];
        if (this.mainWindow && !this.mainWindow.IsDestroyed()) {
            windows.push({
                WindowId: 'main',
                Kind: 'main',
                Route: this.navigationState.Route,
                ChatConversationId: this.navigationState.ChatConversationId,
                DashboardId: this.navigationState.DashboardId,
                EntityName: this.navigationState.EntityName,
                RecordKey: this.navigationState.RecordKey,
                AppSlug: this.navigationState.AppSlug,
                Bounds: this.mainWindow.GetBounds(),
            });
        }
        for (const [dashboardId, win] of this.tornOffDashboards.entries()) {
            if (!win.IsDestroyed()) {
                windows.push({
                    WindowId: `dashboard:${dashboardId}`,
                    Kind: 'dashboard',
                    Route: 'dashboards',
                    DashboardId: dashboardId,
                    Bounds: win.GetBounds(),
                });
            }
        }
        if (this.pinnedWidgetsManager) {
            for (const entry of this.pinnedWidgetsManager.ListPinnedWidgets()) {
                windows.push({
                    WindowId: `widget:${entry.Config.PlacementId}`,
                    Kind: 'desktop-widget',
                    Route: this.navigationState.Route,
                    PinnedWidgetId: entry.Config.PlacementId,
                    AlwaysOnTop: entry.Config.PinMode === 'floating-hud',
                    Bounds: entry.Config.Bounds,
                });
            }
        }
        return {
            Version: WORKSPACE_SNAPSHOT_SCHEMA_VERSION,
            CapturedAt: new Date().toISOString(),
            ActiveRoute: this.navigationState.Route,
            ActiveChatConversationId: this.navigationState.ChatConversationId,
            ActiveDashboardId: this.navigationState.DashboardId,
            ...(this.navigationState.EntityName ? { ActiveEntityName: this.navigationState.EntityName } : {}),
            ...(this.navigationState.RecordKey ? { ActiveRecordKey: this.navigationState.RecordKey } : {}),
            ...(this.navigationState.AppSlug ? { ActiveAppSlug: this.navigationState.AppSlug } : {}),
            OpenWindows: windows,
        };
    }

    /** Restores main window navigation, Chat/Dashboard context, and torn-off Dashboard windows. */
    public async RestoreWorkspaceSnapshot(snapshot: DesktopWorkspaceSnapshot): Promise<void> {
        const mainWinSnap = snapshot.OpenWindows.find((w) => w.Kind === 'main');
        const restoredNav: DesktopNavigationState = {
            Route: snapshot.ActiveRoute,
            ChatConversationId: snapshot.ActiveChatConversationId ?? mainWinSnap?.ChatConversationId,
            DashboardId: snapshot.ActiveDashboardId ?? mainWinSnap?.DashboardId,
            EntityName: snapshot.ActiveEntityName ?? mainWinSnap?.EntityName,
            RecordKey: snapshot.ActiveRecordKey ?? mainWinSnap?.RecordKey,
            AppSlug: snapshot.ActiveAppSlug ?? mainWinSnap?.AppSlug,
        };
        // Pass restored route via initial URL hash so Angular's Initialize() applies it deterministically
        // even before ipcRenderer listeners are attached after did-finish-load.
        const initialHash = BuildShellNavigationHash(restoredNav);
        await this.EnsureMainWindow(mainWinSnap?.Bounds, initialHash);
        await this.NavigateMain(restoredNav);

        for (const winSnap of snapshot.OpenWindows) {
            if (winSnap.Kind === 'dashboard' && winSnap.DashboardId) {
                await this.TearOffDashboard(winSnap.DashboardId, { Bounds: winSnap.Bounds });
            }
        }
    }

    /** Cleanly releases shortcuts, deep links, tray, notifications, and open desktop windows. */
    public Dispose(): void {
        this.disposed = true;
        for (const unsub of this.appUnsubscribers) {
            unsub();
        }
        this.appUnsubscribers.length = 0;
        this.shortcutManager?.Dispose();
        this.deepLinkRouter?.Dispose();
        this.trayController?.Dispose();
        this.pinnedWidgetsManager?.Dispose();
        this.miniBarController?.Dispose();
        this.mediaPermissionsManager?.Dispose();
        this.updateAdapter?.Dispose();
        for (const win of this.pendingTearOffWindows.values()) {
            if (!win.IsDestroyed()) {
                win.Destroy();
            }
        }
        this.pendingTearOffWindows.clear();
        this.pendingTearOffDashboards.clear();
        for (const win of this.tornOffDashboards.values()) {
            if (!win.IsDestroyed()) {
                win.Destroy();
            }
        }
        this.tornOffDashboards.clear();
        for (const win of this.pendingSecondaryWindows) {
            if (!win.IsDestroyed()) {
                win.Destroy();
            }
        }
        this.pendingSecondaryWindows.clear();
        for (const win of this.secondaryWindows) {
            if (!win.IsDestroyed()) {
                win.Destroy();
            }
        }
        this.secondaryWindows.clear();
        if (this.pendingQuickSummonWindow && !this.pendingQuickSummonWindow.IsDestroyed()) {
            this.pendingQuickSummonWindow.Destroy();
        }
        this.pendingQuickSummonWindow = null;
        this.quickSummonPending = null;
        if (this.quickSummonWindow && !this.quickSummonWindow.IsDestroyed()) {
            this.quickSummonWindow.Destroy();
        }
        this.quickSummonWindow = null;
        if (this.pendingMainWindow && !this.pendingMainWindow.IsDestroyed()) {
            this.pendingMainWindow.Destroy();
        }
        this.pendingMainWindow = null;
        this.mainWindowPending = null;
        if (this.mainWindow && !this.mainWindow.IsDestroyed()) {
            this.mainWindow.Destroy();
        }
        this.mainWindow = null;
        this.notificationManager?.ClearBadgeCount();
        this.initialized = false;
    }

    private installNativeApplicationMenu(): void {
        if (!this.menuHost) {
            return;
        }
        InstallDesktopApplicationMenu(this.menuHost, {
            Platform: this.appHost.GetPlatform(),
            OnNewWindow: () => {
                void this.OpenAdditionalWindow();
            },
            OnQuickSummon: () => {
                void this.ToggleQuickSummon(true);
            },
            OnNavigateRoute: (route) => {
                void this.NavigateMain({ Route: route });
            },
            OnTearOffActiveDashboard: () => {
                const targetId = this.navigationState.DashboardId ?? 'home';
                void this.TearOffDashboard(targetId);
            },
            OnCheckForUpdates: () => {
                void this.updateAdapter?.CheckForUpdates();
            },
            OnOpenDocs: () => {
                void this.onOpenExternalUrl?.('https://docs.memberjunction.org');
            },
        });
    }
}

/** Builds the deterministic `#/...` renderer hash route corresponding to a {@link DesktopNavigationState}. */
export function BuildShellNavigationHash(state: DesktopNavigationState): string {
    if (state.AppSlug) {
        return `#/app/${encodeURIComponent(state.AppSlug)}`;
    }
    if (state.Route === 'dashboards') {
        return state.DashboardId ? `#/dashboards/${encodeURIComponent(state.DashboardId)}` : '#/dashboards';
    }
    if (state.Route === 'explorer') {
        if (state.EntityName && state.RecordKey) {
            return `#/explorer/${encodeURIComponent(state.EntityName)}/${encodeURIComponent(state.RecordKey)}`;
        }
        if (state.EntityName) {
            return `#/explorer/${encodeURIComponent(state.EntityName)}`;
        }
        return '#/explorer';
    }
    if (state.VoiceSessionActive) {
        return '#/livekit';
    }
    return state.ChatConversationId ? `#/chat/${encodeURIComponent(state.ChatConversationId)}` : '#/chat';
}

function serializeNavigationState(state: DesktopNavigationState): JsonObject {
    const obj: JsonObject = { Route: state.Route };
    if (state.ChatConversationId !== undefined) {
        obj.ChatConversationId = state.ChatConversationId;
    }
    if (state.DashboardId !== undefined) {
        obj.DashboardId = state.DashboardId;
    }
    if (state.EntityName !== undefined) {
        obj.EntityName = state.EntityName;
    }
    if (state.RecordKey !== undefined) {
        obj.RecordKey = state.RecordKey;
    }
    if (state.ApprovalId !== undefined) {
        obj.ApprovalId = state.ApprovalId;
    }
    if (state.AppSlug !== undefined) {
        obj.AppSlug = state.AppSlug;
    }
    if (state.VoiceSessionActive !== undefined) {
        obj.VoiceSessionActive = state.VoiceSessionActive;
    }
    if (state.PromptText !== undefined) {
        obj.PromptText = state.PromptText;
    }
    if (state.AgentId !== undefined) {
        obj.AgentId = state.AgentId;
    }
    if (state.AgentName !== undefined) {
        obj.AgentName = state.AgentName;
    }
    return obj;
}

function formatRecordKey(primaryKey: WidgetOpenRecordRequest['primaryKey']): string {
    if (Array.isArray(primaryKey)) {
        return primaryKey.map((item) => `${item.fieldName}|${String(item.value)}`).join('||');
    }
    return Object.entries(primaryKey)
        .map(([field, val]) => `${field}|${String(val)}`)
        .join('||');
}
