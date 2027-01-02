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
    DesktopStateStore,
    DisplayBounds,
    ElectronAppHost,
    ElectronApplicationMenuHost,
    ElectronBrowserWindow,
    ElectronBrowserWindowFactory,
    ElectronBrowserWindowOptions,
    ElectronGlobalShortcutHost,
    ElectronProtocolHost,
    ElectronScreenHost,
    ElectronTitleBarOverlayOptions,
    ElectronTitleBarStyle,
} from '../contracts/electron-host.js';
import {
    BuildAllowedShellOrigins,
    BuildPreloadAdditionalArguments,
    BuildPreloadWebPreferences,
    DESKTOP_IPC_CHANNELS,
    DesktopSecurityError,
    NormalizeShellOrigin,
    ValidateTearOffRelativePath,
    type DesktopShellMenuAction,
    type DesktopTitleBarOverlayTheme,
} from '../preload/desktop-preload-bridge.js';
import { InstallDesktopApplicationMenu } from './desktop-menu.js';
import type { DesktopRealtimeMiniBarController } from './desktop-companion-windows.js';
import type { DesktopMediaPermissionsManager } from './desktop-media-permissions.js';
import { IsBundledDesktopShellTarget } from './desktop-standalone-screen-picker.js';
import type { LocalAssetProtocolHandler } from './local-asset-protocol.js';
import {
    ExtractMjDeepLinkFromArgv,
    type DesktopDeepLinkRouter,
    type DesktopNotificationManager,
    type ParsedMjDeepLink,
} from './notifications-and-deeplinks.js';
import type { DesktopTrayController, PinnedDesktopWidgetsManager } from './tray-and-pinned-widgets.js';
import {
    ClampWindowBoundsToDisplays,
    ComputeWorkspacePartitionId,
    ValidateWorkspaceExplorerUrl,
    type SavedWorkspaceEntry,
    type SavedWorkspaceWindowBounds,
    type WorkspaceRegistry,
} from './workspace-registry.js';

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
const DEFAULT_LOCAL_TRAFFIC_LIGHT_POSITION = { X: 14, Y: 12 } as const; // Centered in local app://mj-shell compact header
const FALLBACK_OVERLAY_TITLEBAR_HEIGHT_PX = 36; // Compact visible native drag bar height when older Explorer misses Handshake()
const DEFAULT_OVERLAY_COLOR = '#00000000'; // Transparent overlay background matching Explorer header surface
const DEFAULT_OVERLAY_SYMBOL_COLOR = '#64748b'; // Neutral slate window controls before Explorer theme sync
const FALLBACK_OVERLAY_COLOR = '#1f2937'; // High-contrast fallback titlebar background for older Explorers
const FALLBACK_OVERLAY_SYMBOL_COLOR = '#f9fafb'; // High-contrast fallback titlebar controls for older Explorers
const LOCAL_CONNECT_SCREEN_URL = 'app://mj-shell/index.html';

/** Current navigation target tracked by the main desktop shell window. */
export interface DesktopNavigationState {
    Route: DesktopPrimaryRoute;
    ChatConversationId?: string;
    MessageId?: string;
    DashboardId?: string;
    EntityName?: string;
    RecordKey?: string;
    ApprovalId?: string;
    AppSlug?: string;
    InboxThreadKey?: string;
    NotificationId?: string;
    WebPath?: string;
    VoiceSessionActive?: boolean;
    PromptText?: string;
    AgentId?: string;
    AgentName?: string;
}

/** Persisted storage key for background-resident & Launch-at-Login desktop preferences (Decision A3). */
export const DEFAULT_DESKTOP_RESIDENT_PREFS_KEY = 'mj-desktop-resident-prefs';

/** Persisted background-resident & Launch-at-Login settings for `@memberjunction/desktop-app` (Decision A3). */
export interface DesktopResidentSettings {
    readonly KeepRunningInBackground: boolean;
    readonly LaunchAtLogin: boolean;
    readonly WindowsTrayNoticeShown: boolean;
    readonly PausedUntilIso: string | null;
}

/** Partial update accepted by {@link DesktopAppShell.SetResidentSettings}. */
export interface DesktopResidentSettingsPatch {
    readonly KeepRunningInBackground?: boolean;
    readonly LaunchAtLogin?: boolean;
    readonly PausedUntilIso?: string | null;
}

/** Payload submitted from the Quick Summon spotlight overlay. */
export interface QuickSummonSubmitPayload {
    readonly PromptText?: string;
    readonly AgentId?: string;
    readonly AgentName?: string;
    readonly StartVoice?: boolean;
    readonly ConversationId?: string;
    readonly MessageId?: string;
    readonly DashboardId?: string;
    readonly ApprovalId?: string;
    readonly EntityName?: string;
    readonly RecordKey?: string;
    readonly AppSlug?: string;
    readonly InboxThreadKey?: string;
    readonly NotificationId?: string;
    readonly WebPath?: string;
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
    readonly WorkspaceRegistry?: WorkspaceRegistry;
    readonly StateStore?: DesktopStateStore;
    readonly InitialWorkspace?: SavedWorkspaceEntry | null;
    /** Default background-resident setting when closing the main window (Decision A3 default: `true` when tray is active). */
    readonly KeepRunningInBackground?: boolean;
    /** When `true` (`--launch-hidden` auto-start), create the main window hidden in the tray without stealing focus. */
    readonly LaunchHidden?: boolean;
    readonly AppName?: string;
    /** Brand documentation / support URL opened by Help -> "<AppName> Documentation". */
    readonly DocsUrl?: string;
    readonly PreloadScriptPath?: string;
    readonly MainShellUrl?: string;
    readonly ConnectScreenUrl?: string;
    readonly QuickSummonUrl?: string;
    readonly HandshakeFallbackTimeoutMs?: number;
    readonly OnNavigationChanged?: (state: DesktopNavigationState) => void;
    readonly OnRecordOpened?: (request: WidgetOpenRecordRequest) => void;
    readonly OnOpenExternalUrl?: (url: string) => Promise<boolean> | void;
    readonly OnWorkspaceChanged?: (workspace: SavedWorkspaceEntry | null) => void;
    readonly OnClearPartitionStorage?: (partitionId: string) => Promise<void> | void;
    readonly OnClearKeychainForPartition?: (partitionId: string) => Promise<void> | void;
    readonly OnClearNotetakerForPartition?: (partitionId: string) => Promise<void> | void;
    readonly OnHandshakeTimeoutFallback?: (
        window: ElectronBrowserWindow,
        workspace: SavedWorkspaceEntry | null
    ) => void;
}

interface ResolvedMainWindowTarget {
    readonly Url: string;
    readonly Origin: string | null;
    readonly PartitionId?: string;
    readonly IsConnectedExplorer: boolean;
    readonly Workspace: SavedWorkspaceEntry | null;
}

/**
 * Primary desktop shell orchestrator for Windows, macOS, and Linux.
 */
export class DesktopAppShell implements DesktopWorkspaceStateProvider {
    public static readonly HANDSHAKE_FALLBACK_TIMEOUT_MS = 1_500; // Fallback timeout before showing usable native titlebar for older Explorers without Handshake()
    public static readonly MACOS_EXPLORER_TRAFFIC_LIGHT_POSITION = { X: 16, Y: 22 } as const; // Centered vertically in Explorer's 60px .shell-header
    public static readonly MACOS_TEAR_OFF_TRAFFIC_LIGHT_POSITION = { X: 14, Y: 13 } as const; // Centered vertically in Explorer's 40px tear-off header
    public static readonly DEFAULT_OVERLAY_TITLEBAR_HEIGHT_PX = 60; // Matches Explorer's 60px .shell-header
    public static readonly TEAR_OFF_OVERLAY_TITLEBAR_HEIGHT_PX = 40; // Matches Explorer's 40px tear-off header

    private readonly appHost: ElectronAppHost;
    private readonly windowFactory: ElectronBrowserWindowFactory;
    private readonly screenHost: ElectronScreenHost;
    private readonly protocolHost: ElectronProtocolHost;
    private readonly assetProtocol: LocalAssetProtocolHandler;
    private readonly appName: string;
    private readonly docsUrl: string;
    private readonly preloadScriptPath?: string;
    private readonly mainShellUrl: string;
    private readonly connectScreenUrl: string;
    private readonly quickSummonUrl: string;
    private readonly handshakeFallbackTimeoutMs: number;
    private readonly onNavigationChanged?: (state: DesktopNavigationState) => void;
    private readonly onRecordOpened?: (request: WidgetOpenRecordRequest) => void;
    private readonly onOpenExternalUrl?: (url: string) => Promise<boolean> | void;
    private readonly onWorkspaceChanged?: (workspace: SavedWorkspaceEntry | null) => void;
    private readonly onClearPartitionStorage?: (partitionId: string) => Promise<void> | void;
    private readonly onClearKeychainForPartition?: (partitionId: string) => Promise<void> | void;
    private readonly onClearNotetakerForPartition?: (partitionId: string) => Promise<void> | void;
    private readonly onHandshakeTimeoutFallback?: (
        window: ElectronBrowserWindow,
        workspace: SavedWorkspaceEntry | null
    ) => void;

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
    private readonly workspaceRegistry?: WorkspaceRegistry;
    private readonly stateStore?: DesktopStateStore;
    private readonly launchHidden: boolean;

    private keepRunningInBackground: boolean;
    private launchAtLogin = false;
    private windowsTrayNoticeShown = false;
    private isQuitting = false;
    private awaitingInitialHiddenWake = false;
    private pendingMaximizedOnShow = false;
    private currentTaskbarBadgeCount = 0;

    private mainWindow: ElectronBrowserWindow | null = null;
    private mainWindowPartitionId: string | undefined;
    private mainWindowOrigin: string | null = null;
    /** The primary window's page load in flight, shared by callers that ask for the window meanwhile. */
    private mainWindowPending: Promise<ElectronBrowserWindow> | null = null;
    /** Identifies the primary window's latest page load, so an older one can tell it was replaced. */
    private mainWindowLoadId = 0;
    private quickSummonWindow: ElectronBrowserWindow | null = null;
    private quickSummonPending: Promise<ElectronBrowserWindow> | null = null;
    private pendingQuickSummonWindow: ElectronBrowserWindow | null = null;
    private readonly tornOffDashboards = new Map<string, ElectronBrowserWindow>();
    private readonly pendingTearOffDashboards = new Map<string, Promise<ElectronBrowserWindow>>();
    private readonly pendingTearOffWindows = new Map<string, ElectronBrowserWindow>();
    private readonly tornOffUrlWindows = new Map<string, ElectronBrowserWindow>();
    private readonly secondaryWindows = new Set<ElectronBrowserWindow>();
    private readonly appUnsubscribers: Array<() => void> = [];

    private activeWorkspace: SavedWorkspaceEntry | null = null;
    private handshakeReceived = false;
    private handshakeFallbackActive = false;
    private handshakeTimer: ReturnType<typeof setTimeout> | null = null;
    private titleBarOverlayTheme: DesktopTitleBarOverlayTheme | null = null;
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
        this.workspaceRegistry = options.WorkspaceRegistry;
        this.stateStore = options.StateStore;
        this.launchHidden = options.LaunchHidden === true;
        this.keepRunningInBackground = options.KeepRunningInBackground ?? false;
        this.activeWorkspace = options.InitialWorkspace ?? options.WorkspaceRegistry?.GetActive() ?? null;
        this.appName = options.AppName ?? 'MemberJunction';
        this.docsUrl = options.DocsUrl?.trim() || 'https://docs.memberjunction.org';
        this.preloadScriptPath = options.PreloadScriptPath;
        this.mainShellUrl = options.MainShellUrl ?? LOCAL_CONNECT_SCREEN_URL;
        this.connectScreenUrl = options.ConnectScreenUrl ?? LOCAL_CONNECT_SCREEN_URL;
        this.quickSummonUrl = options.QuickSummonUrl ?? 'app://mj-shell/quick-summon.html';
        this.handshakeFallbackTimeoutMs =
            options.HandshakeFallbackTimeoutMs ?? DesktopAppShell.HANDSHAKE_FALLBACK_TIMEOUT_MS;
        this.onNavigationChanged = options.OnNavigationChanged;
        this.onRecordOpened = options.OnRecordOpened;
        this.onOpenExternalUrl = options.OnOpenExternalUrl;
        this.onWorkspaceChanged = options.OnWorkspaceChanged;
        this.onClearPartitionStorage = options.OnClearPartitionStorage;
        this.onClearKeychainForPartition = options.OnClearKeychainForPartition;
        this.onClearNotetakerForPartition = options.OnClearNotetakerForPartition;
        this.onHandshakeTimeoutFallback = options.OnHandshakeTimeoutFallback;
        this.authAdapter?.SetActiveScope(this.ActiveWorkspacePartitionId);
    }

    /** Returns the current main-window navigation state (`chat`, `dashboards`, or `explorer`). */
    public get CurrentNavigation(): DesktopNavigationState {
        return { ...this.navigationState };
    }

    /** Returns all open torn-off Card Grid Dashboard windows keyed by `dashboardId`. */
    public get OpenDashboardWindows(): ReadonlyMap<string, ElectronBrowserWindow> {
        return this.tornOffDashboards;
    }

    /** Returns all open torn-off Explorer tab URL windows keyed by validated relative path. */
    public get OpenTearOffUrlWindows(): ReadonlyMap<string, ElectronBrowserWindow> {
        return this.tornOffUrlWindows;
    }

    /** Returns the currently connected workspace entry, or `null` when running on the local shell. */
    public get ActiveWorkspace(): SavedWorkspaceEntry | null {
        return this.activeWorkspace;
    }

    /** Returns the active workspace identifier, or `null` when no workspace is connected. */
    public get ActiveWorkspaceId(): string | null {
        return this.activeWorkspace?.Id ?? null;
    }

    /** Returns the active connected Explorer origin, or `null` when running on the local shell. */
    public get ActiveWorkspaceOrigin(): string | null {
        return this.resolveMainWindowTarget().Origin;
    }

    /** Returns the bound remote origin of the currently open main window, or `null` when it hosts the local shell. */
    public get MainWindowOrigin(): string | null {
        return this.mainWindowOrigin;
    }

    /** Returns the active connected workspace's isolated partition ID, or `null` when running on the local shell. */
    public get ActiveWorkspacePartitionId(): string | null {
        return this.resolveMainWindowTarget().PartitionId ?? null;
    }

    /** Clears Chromium session partition storage for the active workspace when connected. */
    public async ClearActiveWorkspaceStorage(): Promise<void> {
        const partitionId = this.ActiveWorkspacePartitionId;
        if (partitionId) {
            await this.onClearPartitionStorage?.(partitionId);
        }
    }

    /** Returns `true` once the connected Explorer renderer has completed `Shell.Handshake()`. */
    public get HandshakeReceived(): boolean {
        return this.handshakeReceived;
    }

    /** Returns `true` when the 1500ms handshake timeout activated the fallback native titlebar. */
    public get HasFallbackTitlebar(): boolean {
        return this.handshakeFallbackActive;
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
        for (const win of this.tornOffUrlWindows.values()) {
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
                // Skip spurious macOS login-launch `activate` until the user explicitly wakes the window.
                if (this.awaitingInitialHiddenWake) {
                    return;
                }
                void this.EnsureMainWindow();
            }),
            this.appHost.On('second-instance', (payload) => {
                const activeSchemes = this.deepLinkRouter ? [this.deepLinkRouter.ProtocolScheme] : undefined;
                const hasDeepLink = payload?.Argv ? ExtractMjDeepLinkFromArgv(payload.Argv, activeSchemes) !== null : false;
                if (!hasDeepLink) {
                    void this.EnsureMainWindow();
                }
            }),
            this.appHost.On('before-quit', () => {
                this.isQuitting = true;
            }),
            this.appHost.On('will-quit', () => {
                this.isQuitting = true;
                this.Dispose();
            })
        );

        await this.loadResidentSettings();

        const loginItem = this.appHost.GetLoginItemSettings?.(
            this.appHost.GetPlatform() === 'win32' ? { Args: ['--launch-hidden'] } : undefined
        );
        const shouldBootHidden =
            this.launchHidden ||
            (this.appHost.GetPlatform() === 'darwin' &&
                (loginItem?.WasOpenedAtLogin === true || loginItem?.WasOpenedAsHidden === true));

        const restored = await this.updateAdapter?.RestorePendingWorkspaceSnapshot();
        if (!restored) {
            if (shouldBootHidden) {
                this.awaitingInitialHiddenWake = true;
                await this.createMainWindowForTarget(this.resolveMainWindowTarget(), undefined, undefined, false);
            } else {
                await this.EnsureMainWindow();
            }
        }
        if (this.disposed) {
            return;
        }

        this.shortcutManager?.Register();
        this.deepLinkRouter?.Register();
        this.trayController?.Initialize();
        this.SyncTrayResidentState();
        this.installNativeApplicationMenu();
        await this.pinnedWidgetsManager?.RestorePinnedWidgets();

        if (this.authAdapter) {
            await this.authAdapter.IsAuthenticated();
        }
        this.initialized = true;
    }

    /** Returns `true` when closing the main window hides to the system tray instead of exiting. */
    public get KeepRunningInBackground(): boolean {
        return this.keepRunningInBackground;
    }

    /** Returns `true` when OS Launch-at-Login is enabled. */
    public get LaunchAtLogin(): boolean {
        return this.launchAtLogin;
    }

    /** Returns `true` once explicit app quit (`QuitApp`, `BeginQuitForUpdate`, `before-quit`, or OS shutdown) has started. */
    public get IsQuitting(): boolean {
        return this.isQuitting;
    }

    /** Marks the shell as quitting prior to `autoUpdater.QuitAndInstall()` so hide-to-tray never traps updates. */
    public BeginQuitForUpdate(): void {
        this.isQuitting = true;
    }

    /** Resets the quitting guard if `autoUpdater.QuitAndInstall()` throws before closing the app. */
    public CancelQuitForUpdate(): void {
        this.isQuitting = false;
    }

    /** Returns `true` when a native tray icon has been created and is active for background residency. */
    public get HasActiveTray(): boolean {
        return Boolean(this.trayController?.IsActive);
    }

    /** Returns current persisted resident & notification-pause settings. */
    public GetResidentSettings(): DesktopResidentSettings {
        return {
            KeepRunningInBackground: this.keepRunningInBackground,
            LaunchAtLogin: this.launchAtLogin,
            WindowsTrayNoticeShown: this.windowsTrayNoticeShown,
            PausedUntilIso: this.notificationManager?.PausedUntilIso ?? null,
        };
    }

    /** Updates background-resident mode, Launch-at-Login (`app.setLoginItemSettings`), and/or pause window. */
    public async SetResidentSettings(patch: DesktopResidentSettingsPatch): Promise<DesktopResidentSettings> {
        if (typeof patch.KeepRunningInBackground === 'boolean') {
            this.keepRunningInBackground = patch.KeepRunningInBackground;
        }
        if (typeof patch.LaunchAtLogin === 'boolean') {
            this.launchAtLogin = patch.LaunchAtLogin;
            this.appHost.SetLoginItemSettings?.({
                OpenAtLogin: this.launchAtLogin,
                OpenAsHidden: true,
                Args: this.launchAtLogin ? ['--launch-hidden'] : [],
            });
        }
        if (patch.PausedUntilIso !== undefined) {
            this.notificationManager?.SetPausedUntil(patch.PausedUntilIso);
        }
        this.SyncTrayResidentState();
        await this.persistResidentSettings();
        return this.GetResidentSettings();
    }

    /** Re-syncs native tray context menu labels (e.g. after pause timer expiry). */
    public SyncTrayResidentState(): void {
        this.trayController?.SetResidentMenuState({
            KeepRunningInBackground: this.keepRunningInBackground,
            LaunchAtLogin: this.launchAtLogin,
            NotificationsPaused: this.notificationManager?.IsPaused ?? false,
        });
    }

    /** Updates Windows taskbar overlay badge on the main window (no-op on macOS/Linux). */
    public UpdateTaskbarBadge(count: number): void {
        const clamped = Math.max(0, Math.floor(Number.isFinite(count) ? count : 0));
        this.currentTaskbarBadgeCount = clamped;
        if (this.appHost.GetPlatform() === 'win32') {
            const win = this.MainWindow;
            win?.SetOverlayBadge?.(
                clamped,
                clamped > 0 ? `${clamped} unread notification${clamped === 1 ? '' : 's'}` : ''
            );
        }
    }

    /** Creates or focuses the primary MemberJunction Desktop window with custom titlebar style. */
    public async EnsureMainWindow(bounds?: DisplayBounds, initialHash?: string): Promise<ElectronBrowserWindow> {
        return this.CreateOrShowMainWindow(bounds, initialHash);
    }

    /**
     * Creates or focuses the primary window, binding isolated session partitions, exact
     * per-workspace `--mj-allowed-origins`, clamped saved bounds, platform titlebar chrome,
     * and the 1500ms handshake fallback timer when loading a connected Explorer workspace.
     * Resolves once the window's page has loaded, for every caller that asks while it is loading.
     */
    public async CreateOrShowMainWindow(bounds?: DisplayBounds, initialHash?: string): Promise<ElectronBrowserWindow> {
        this.throwIfDisposed();
        this.awaitingInitialHiddenWake = false;
        const existing = this.MainWindow;
        if (existing) {
            if (existing.IsMinimized?.()) {
                existing.Restore?.();
            }
            if (this.pendingMaximizedOnShow) {
                this.pendingMaximizedOnShow = false;
                existing.Maximize?.();
            }
            existing.Show();
            this.appHost.Focus?.({ Steal: true });
            existing.Focus();
            return this.mainWindowPending ?? existing;
        }
        const target = this.resolveMainWindowTarget();
        return this.createMainWindowForTarget(target, bounds, initialHash);
    }

    /**
     * Connects the primary window to a validated {@link SavedWorkspaceEntry} or Explorer URL,
     * updating {@link WorkspaceRegistry}, origin trust bindings, and isolated session partition.
     */
    public async ConnectToWorkspace(workspaceOrUrl: SavedWorkspaceEntry | string): Promise<SavedWorkspaceEntry> {
        const entry = await this.resolveOrUpsertWorkspace(workspaceOrUrl);
        this.throwIfDisposed();
        const originChanged = this.mainWindowOrigin !== entry.ExplorerOrigin;
        this.activeWorkspace = entry;
        this.authAdapter?.SetActiveScope(entry.PartitionId);
        this.onWorkspaceChanged?.(entry);

        if (originChanged) {
            this.closeAllWorkspaceAuxiliaryWindows();
        }

        const target: ResolvedMainWindowTarget = {
            Url: entry.ExplorerUrl,
            Origin: entry.ExplorerOrigin,
            PartitionId: entry.PartitionId,
            IsConnectedExplorer: true,
            Workspace: entry,
        };

        const existing = this.MainWindow;
        if (existing && this.mainWindowPartitionId === entry.PartitionId && !originChanged) {
            this.startHandshakeFallbackTimer(existing);
            presentWindow(await this.loadMainWindow(existing, entry.ExplorerUrl, true));
            return entry;
        }

        this.destroyMainWindowForRebind();
        await this.createMainWindowForTarget(target);
        return entry;
    }

    /** Records a connected Explorer `Shell.Handshake()` call and cancels the fallback titlebar timer. */
    public RecordHandshake(_info?: JsonObject): JsonObject {
        this.clearHandshakeTimer();
        this.handshakeReceived = true;
        this.handshakeFallbackActive = false;
        const target = this.resolveMainWindowTarget();
        const workspace = this.activeWorkspace ?? target.Workspace;
        const overlaySupported = this.isTitleBarOverlayPlatform();
        return {
            Accepted: true,
            DesktopVersion: this.appHost.GetVersion(),
            Platform: this.appHost.GetPlatform(),
            ...(workspace ? { WorkspaceId: workspace.Id, WorkspaceName: workspace.Name } : {}),
            ...(target.IsConnectedExplorer ? { ExplorerUrl: target.Url } : {}),
            SupportsTitleBarOverlay: overlaySupported,
            SupportsTearOffUrl: target.IsConnectedExplorer,
            TitleBarOverlayEnabled: overlaySupported,
            HandshakeAt: new Date().toISOString(),
        };
    }

    /**
     * Opens or focuses a frameless secondary Explorer window for a validated same-origin relative path
     * with `?mjWindowMode=tearoff`, sharing the active workspace's session partition (`SharedWorker`).
     */
    public async TearOffUrl(relativePath: string, title?: string): Promise<boolean> {
        this.throwIfDisposed();
        const validatedPath = ValidateTearOffRelativePath(relativePath);
        const target = this.resolveMainWindowTarget();
        if (!target.IsConnectedExplorer || !target.Origin) {
            return false;
        }
        const fullUrl = buildTearOffTargetUrl(validatedPath, target.Origin);
        const existing = this.tornOffUrlWindows.get(validatedPath);
        if (existing && !existing.IsDestroyed()) {
            existing.Show();
            existing.Focus();
            return true;
        }

        const win = this.createTearOffUrlWindow(validatedPath, fullUrl, target, title);
        await this.loadAuxiliaryWindow(win, fullUrl, true);
        return !win.IsDestroyed();
    }

    /** Updates Windows/Linux native `titleBarOverlay` colors across the main, secondary, and torn-off Explorer windows while preserving per-window heights. */
    public SetTitleBarOverlayTheme(theme: DesktopTitleBarOverlayTheme, senderWindowId?: number): boolean {
        const fromTearOff = senderWindowId !== undefined && this.isTearOffUrlWindowId(senderWindowId);
        const preservedPrimaryHeight = fromTearOff
            ? this.titleBarOverlayTheme?.Height
            : (theme.Height ?? this.titleBarOverlayTheme?.Height);
        this.titleBarOverlayTheme = {
            Color: theme.Color,
            SymbolColor: theme.SymbolColor,
            ...(preservedPrimaryHeight !== undefined ? { Height: preservedPrimaryHeight } : {}),
        };
        if (!this.isTitleBarOverlayPlatform()) {
            return false;
        }
        const primaryHeight = preservedPrimaryHeight ?? DesktopAppShell.DEFAULT_OVERLAY_TITLEBAR_HEIGHT_PX;
        let applied = 0;
        for (const entry of this.collectExplorerChromeWindows(primaryHeight)) {
            if (entry.Window.SetTitleBarOverlay) {
                entry.Window.SetTitleBarOverlay({
                    color: theme.Color,
                    symbolColor: theme.SymbolColor,
                    height: entry.OverlayHeight,
                });
                applied += 1;
            }
        }
        return applied > 0;
    }

    /** Dispatches a native OS menu action to the focused primary window over IPC. */
    public SendMenuAction(action: DesktopShellMenuAction): boolean {
        const win = this.MainWindow;
        if (!win) {
            return false;
        }
        win.Send(DESKTOP_IPC_CHANNELS.ShellMenuAction, action);
        return true;
    }

    /** Switches directly to a saved workspace ID or opens the local Workspace Switcher surface. */
    public async SwitchWorkspace(workspaceId?: string): Promise<boolean> {
        const trimmedId = typeof workspaceId === 'string' ? workspaceId.trim() : '';
        if (trimmedId) {
            const entry = this.workspaceRegistry?.GetById(trimmedId) ?? null;
            if (!entry) {
                return false;
            }
            await this.ConnectToWorkspace(entry);
            return true;
        }
        await this.openLocalShellRoute('#/workspaces');
        return true;
    }

    /** Opens the local Workspace Manager screen on `app://mj-shell`. */
    public async ManageWorkspaces(): Promise<boolean> {
        await this.openLocalShellRoute('#/workspaces?mode=manage');
        return true;
    }

    /** Lists all persisted workspaces from {@link WorkspaceRegistry} as JSON-serializable objects. */
    public ListWorkspaces(): readonly JsonObject[] {
        const activeId = this.activeWorkspace?.Id ?? this.workspaceRegistry?.GetActive()?.Id ?? null;
        return (this.workspaceRegistry?.List() ?? []).map((entry) => SerializeWorkspaceEntry(entry, activeId));
    }

    /** Removes a workspace from {@link WorkspaceRegistry} and clears both its isolated session partition storage and scoped keychain entry. */
    public async RemoveWorkspace(workspaceId: string): Promise<boolean> {
        const trimmedId = typeof workspaceId === 'string' ? workspaceId.trim() : '';
        if (!trimmedId || !this.workspaceRegistry) {
            return false;
        }
        const target = this.workspaceRegistry.GetById(trimmedId);
        if (!target) {
            return false;
        }
        const wasActive = this.activeWorkspace?.Id === trimmedId;
        const removed = await this.workspaceRegistry.Remove(trimmedId);
        if (!removed) {
            return false;
        }
        await this.onClearPartitionStorage?.(target.PartitionId);
        if (this.onClearKeychainForPartition) {
            await this.onClearKeychainForPartition(target.PartitionId);
        } else {
            await this.authAdapter?.ClearSession(target.PartitionId);
        }
        await this.onClearNotetakerForPartition?.(target.PartitionId);
        if (wasActive) {
            const nextActive = this.workspaceRegistry.GetActive();
            if (nextActive) {
                await this.ConnectToWorkspace(nextActive);
            } else {
                await this.openLocalShellRoute('#/workspaces');
            }
        }
        return true;
    }

    private async createMainWindowForTarget(
        target: ResolvedMainWindowTarget,
        bounds?: DisplayBounds,
        initialHash?: string,
        showOnReady: boolean = true
    ): Promise<ElectronBrowserWindow> {
        this.throwIfDisposed();
        const resolvedBounds = this.resolveMainWindowBounds(bounds, target.Workspace);
        const additionalArgs = target.Origin
            ? BuildPreloadAdditionalArguments(BuildAllowedShellOrigins(target.Origin))
            : undefined;
        const win = this.windowFactory.CreateWindow({
            Title: target.Workspace?.Name ?? this.appName,
            Width: resolvedBounds.Width,
            Height: resolvedBounds.Height,
            X: resolvedBounds.X,
            Y: resolvedBounds.Y,
            MinWidth: DEFAULT_MAIN_WINDOW_MIN_WIDTH,
            MinHeight: DEFAULT_MAIN_WINDOW_MIN_HEIGHT,
            Resizable: true,
            ...this.buildExplorerWindowChrome(target.IsConnectedExplorer),
            ...(target.PartitionId ? { Partition: target.PartitionId } : {}),
            Show: showOnReady,
            WebPreferences: {
                ...BuildPreloadWebPreferences(this.preloadScriptPath, additionalArgs),
                ...(target.PartitionId ? { Partition: target.PartitionId } : {}),
            },
        });
        this.bindMainWindowLifecycle(win, target);
        const loadUrl = buildMainWindowLoadUrl(target.Url, initialHash);
        if (target.IsConnectedExplorer) {
            this.startHandshakeFallbackTimer(win);
        } else {
            this.clearHandshakeTimer();
            this.handshakeReceived = false;
            this.handshakeFallbackActive = false;
        }
        const loaded = await this.loadMainWindow(win, loadUrl, target.IsConnectedExplorer);
        if (!showOnReady) {
            if (loaded === win && resolvedBounds.IsMaximized) {
                this.pendingMaximizedOnShow = true;
            }
            return loaded;
        }
        if (loaded === win && resolvedBounds.IsMaximized && !win.IsDestroyed()) {
            win.Maximize?.();
        }
        return presentWindow(loaded);
    }

    /**
     * Loads `url` into the primary window and shares the load through {@link mainWindowPending}. A load that a newer
     * one replaced resolves with the window that is current then, and one whose window closed resolves with that closed
     * window. A connected Explorer page that fails to load keeps its window, where the window factory shows the offline
     * page; a bundled page that fails keeps its window too and rejects. A load that another navigation of the same
     * page replaced (ERR_ABORTED) is not a failure.
     */
    private async loadMainWindow(
        win: ElectronBrowserWindow,
        url: string,
        isConnectedExplorer: boolean
    ): Promise<ElectronBrowserWindow> {
        const load = this.runMainWindowLoad(win, url, isConnectedExplorer, ++this.mainWindowLoadId);
        this.mainWindowPending = load;
        try {
            return await load;
        } finally {
            if (this.mainWindowPending === load) {
                this.mainWindowPending = null;
            }
        }
    }

    private async runMainWindowLoad(
        win: ElectronBrowserWindow,
        url: string,
        isConnectedExplorer: boolean,
        loadId: number
    ): Promise<ElectronBrowserWindow> {
        try {
            await win.LoadURL(url);
        } catch (err) {
            if (!isConnectedExplorer && loadId === this.mainWindowLoadId && !win.IsDestroyed() && !isAbortedLoad(err instanceof Error ? err : null)) {
                throw err;
            }
        }
        if (loadId === this.mainWindowLoadId) {
            return win;
        }
        return this.mainWindowPending ?? this.MainWindow ?? win;
    }

    /**
     * Loads `url` into a secondary or torn-off window and shows it, unless the window closed meanwhile. A connected
     * Explorer page that fails to load keeps its window, where the window factory shows the offline page; a bundled page
     * that fails keeps its window too and rejects. A load that another navigation of the same page replaced
     * (ERR_ABORTED) is not a failure.
     */
    private async loadAuxiliaryWindow(win: ElectronBrowserWindow, url: string, isConnectedExplorer: boolean): Promise<void> {
        try {
            await win.LoadURL(url);
        } catch (err) {
            if (!isConnectedExplorer && !win.IsDestroyed() && !isAbortedLoad(err instanceof Error ? err : null)) {
                throw err;
            }
        }
        presentWindow(win);
    }

    private throwIfDisposed(): void {
        if (this.disposed) {
            throw new Error('DesktopAppShell has been disposed.');
        }
    }

    private bindMainWindowLifecycle(win: ElectronBrowserWindow, target: ResolvedMainWindowTarget): void {
        this.mainWindow = win;
        this.mainWindowPartitionId = target.PartitionId;
        this.mainWindowOrigin = target.Origin;
        if (target.Workspace && this.workspaceRegistry) {
            this.attachWorkspaceBoundsTracking(win, target.Workspace.Id);
        }
        win.OnBeforeClose?.((preventDefault) => {
            if (!this.isQuitting && this.keepRunningInBackground && this.HasActiveTray) {
                preventDefault();
                win.Hide();
                this.maybeNotifyWindowsBackgroundResidency();
            }
        });
        // Windows emits `query-session-end` / `session-end` on BrowserWindow during OS logoff/shutdown (Opus P2-A).
        win.On('query-session-end', () => {
            this.isQuitting = true;
        });
        win.On('session-end', () => {
            this.isQuitting = true;
        });
        if (this.currentTaskbarBadgeCount > 0 && this.appHost.GetPlatform() === 'win32') {
            win.SetOverlayBadge?.(
                this.currentTaskbarBadgeCount,
                `${this.currentTaskbarBadgeCount} unread notification${this.currentTaskbarBadgeCount === 1 ? '' : 's'}`
            );
        }
        win.On('closed', () => {
            if (this.mainWindow === win) {
                this.clearHandshakeTimer();
                this.mainWindow = null;
                this.mainWindowPartitionId = undefined;
                this.mainWindowOrigin = null;
            }
        });
    }

    private maybeNotifyWindowsBackgroundResidency(): void {
        if (this.appHost.GetPlatform() !== 'win32' || this.windowsTrayNoticeShown || !this.notificationManager) {
            return;
        }
        const result = this.notificationManager.ShowNotification({
            Title: `${this.appName} is running in the background`,
            Body: `${this.appName} stays in the system tray to deliver notifications. Right-click the tray icon to Quit.`,
            Silent: true,
        });
        if (result.Delivered) {
            this.windowsTrayNoticeShown = true;
            void this.persistResidentSettings();
        }
    }

    private async loadResidentSettings(): Promise<void> {
        const loginItem = this.appHost.GetLoginItemSettings?.(
            this.appHost.GetPlatform() === 'win32' ? { Args: ['--launch-hidden'] } : undefined
        );
        if (loginItem) {
            this.launchAtLogin = loginItem.OpenAtLogin;
        }
        if (!this.stateStore) {
            return;
        }
        try {
            const serialized = await this.stateStore.ReadItem(DEFAULT_DESKTOP_RESIDENT_PREFS_KEY);
            if (!serialized) {
                return;
            }
            const raw = JSON.parse(serialized) as Partial<DesktopResidentSettings>;
            if (!raw || typeof raw !== 'object') {
                return;
            }
            if (typeof raw.KeepRunningInBackground === 'boolean') {
                this.keepRunningInBackground = raw.KeepRunningInBackground;
            }
            if (typeof raw.LaunchAtLogin === 'boolean' && !loginItem) {
                this.launchAtLogin = raw.LaunchAtLogin;
            }
            if (typeof raw.WindowsTrayNoticeShown === 'boolean') {
                this.windowsTrayNoticeShown = raw.WindowsTrayNoticeShown;
            }
            if (typeof raw.PausedUntilIso === 'string') {
                this.notificationManager?.SetPausedUntil(raw.PausedUntilIso);
            }
        } catch {
            // Fall back to safe defaults if resident preferences file is unreadable.
        }
    }

    private async persistResidentSettings(): Promise<void> {
        if (!this.stateStore) {
            return;
        }
        try {
            await this.stateStore.WriteItem(
                DEFAULT_DESKTOP_RESIDENT_PREFS_KEY,
                JSON.stringify(this.GetResidentSettings())
            );
        } catch {
            // Best-effort persistence; never crash window lifecycle on storage errors.
        }
    }

    private attachWorkspaceBoundsTracking(win: ElectronBrowserWindow, workspaceId: string): void {
        let lastBounds: SavedWorkspaceWindowBounds = snapshotWindowBounds(win);
        const persistCurrent = (): void => {
            if (!win.IsDestroyed()) {
                lastBounds = snapshotWindowBounds(win);
            }
            if (this.workspaceRegistry?.GetById(workspaceId)) {
                void this.workspaceRegistry.UpdateWindowBounds(workspaceId, lastBounds);
            }
        };
        win.On('move', persistCurrent);
        win.On('resize', persistCurrent);
        win.On('closed', persistCurrent);
    }

    private resolveMainWindowTarget(): ResolvedMainWindowTarget {
        const workspace = this.activeWorkspace ?? this.workspaceRegistry?.GetActive() ?? null;
        if (workspace) {
            this.activeWorkspace = workspace;
            return {
                Url: workspace.ExplorerUrl,
                Origin: workspace.ExplorerOrigin,
                PartitionId: workspace.PartitionId,
                IsConnectedExplorer: true,
                Workspace: workspace,
            };
        }
        if (!IsBundledDesktopShellTarget(this.mainShellUrl)) {
            const origin = NormalizeShellOrigin(this.mainShellUrl);
            const partitionId = ComputeWorkspacePartitionId(origin);
            return {
                Url: this.mainShellUrl,
                Origin: origin,
                PartitionId: partitionId,
                IsConnectedExplorer: true,
                Workspace: null,
            };
        }
        return {
            Url: this.mainShellUrl,
            Origin: null,
            PartitionId: undefined,
            IsConnectedExplorer: false,
            Workspace: null,
        };
    }

    private resolveMainWindowBounds(
        explicitBounds: DisplayBounds | undefined,
        workspace: SavedWorkspaceEntry | null
    ): SavedWorkspaceWindowBounds {
        if (explicitBounds) {
            return {
                X: explicitBounds.X,
                Y: explicitBounds.Y,
                Width: explicitBounds.Width,
                Height: explicitBounds.Height,
            };
        }
        if (workspace?.WindowBounds) {
            return ClampWindowBoundsToDisplays(workspace.WindowBounds, this.screenHost.GetAllDisplays(), {
                Width: DEFAULT_MAIN_WINDOW_WIDTH,
                Height: DEFAULT_MAIN_WINDOW_HEIGHT,
            });
        }
        const primaryWorkArea = this.screenHost.GetPrimaryDisplay().WorkArea;
        return {
            X: Math.round(primaryWorkArea.X + (primaryWorkArea.Width - DEFAULT_MAIN_WINDOW_WIDTH) / 2),
            Y: Math.round(primaryWorkArea.Y + (primaryWorkArea.Height - DEFAULT_MAIN_WINDOW_HEIGHT) / 2),
            Width: DEFAULT_MAIN_WINDOW_WIDTH,
            Height: DEFAULT_MAIN_WINDOW_HEIGHT,
        };
    }

    private buildExplorerWindowChrome(
        isConnectedExplorer: boolean,
        isTearOff: boolean = false
    ): Pick<ElectronBrowserWindowOptions, 'Frame' | 'TitleBarStyle' | 'TrafficLightPosition' | 'TitleBarOverlay'> {
        const isMac = this.appHost.GetPlatform() === 'darwin';
        if (isMac) {
            const trafficLightPosition = isTearOff
                ? DesktopAppShell.MACOS_TEAR_OFF_TRAFFIC_LIGHT_POSITION
                : isConnectedExplorer
                  ? DesktopAppShell.MACOS_EXPLORER_TRAFFIC_LIGHT_POSITION
                  : DEFAULT_LOCAL_TRAFFIC_LIGHT_POSITION;
            return {
                // Match Electron's documented hiddenInset configuration (frame defaults to true;
                // avoids pairing contradictory frame: false with titleBarStyle: 'hiddenInset').
                Frame: true,
                TitleBarStyle: 'hiddenInset',
                TrafficLightPosition: trafficLightPosition,
            };
        }
        const overlayHeight = isTearOff ? DesktopAppShell.TEAR_OFF_OVERLAY_TITLEBAR_HEIGHT_PX : undefined;
        return {
            // Connected Explorer uses Electron's documented titleBarStyle: 'hidden' + titleBarOverlay
            // configuration (frame: true); local connect/dashboard screens render custom HTML controls
            // without a titleBarOverlay so they stay explicitly frameless (frame: false).
            Frame: isConnectedExplorer,
            TitleBarStyle: 'hidden',
            ...(isConnectedExplorer ? { TitleBarOverlay: this.resolveInitialTitleBarOverlay(overlayHeight) } : {}),
        };
    }

    private resolveInitialTitleBarOverlay(explicitHeightPx?: number): ElectronTitleBarOverlayOptions {
        return {
            color: this.titleBarOverlayTheme?.Color ?? DEFAULT_OVERLAY_COLOR,
            symbolColor: this.titleBarOverlayTheme?.SymbolColor ?? DEFAULT_OVERLAY_SYMBOL_COLOR,
            height:
                explicitHeightPx ??
                this.titleBarOverlayTheme?.Height ??
                DesktopAppShell.DEFAULT_OVERLAY_TITLEBAR_HEIGHT_PX,
        };
    }

    private isTitleBarOverlayPlatform(): boolean {
        const platform = this.appHost.GetPlatform();
        return platform === 'win32' || platform === 'linux';
    }

    private startHandshakeFallbackTimer(win: ElectronBrowserWindow): void {
        this.clearHandshakeTimer();
        this.handshakeReceived = false;
        this.handshakeFallbackActive = false;
        const timer = setTimeout(() => {
            this.handshakeTimer = null;
            if (this.mainWindow !== win || win.IsDestroyed() || this.handshakeReceived) {
                return;
            }
            this.activateHandshakeTitlebarFallback(win);
        }, this.handshakeFallbackTimeoutMs);
        if (typeof timer.unref === 'function') {
            timer.unref();
        }
        this.handshakeTimer = timer;
    }

    private activateHandshakeTitlebarFallback(win: ElectronBrowserWindow): void {
        this.handshakeFallbackActive = true;
        if (this.isTitleBarOverlayPlatform()) {
            win.SetTitleBarOverlay?.({
                color: FALLBACK_OVERLAY_COLOR,
                symbolColor: FALLBACK_OVERLAY_SYMBOL_COLOR,
                height: FALLBACK_OVERLAY_TITLEBAR_HEIGHT_PX,
            });
        } else {
            win.SetWindowButtonVisibility?.(true);
        }
        this.onHandshakeTimeoutFallback?.(win, this.activeWorkspace);
    }

    private clearHandshakeTimer(): void {
        if (this.handshakeTimer !== null) {
            clearTimeout(this.handshakeTimer);
            this.handshakeTimer = null;
        }
    }

    private async resolveOrUpsertWorkspace(workspaceOrUrl: SavedWorkspaceEntry | string): Promise<SavedWorkspaceEntry> {
        if (typeof workspaceOrUrl !== 'string') {
            if (this.workspaceRegistry?.GetById(workspaceOrUrl.Id)) {
                return (await this.workspaceRegistry.SetActive(workspaceOrUrl.Id)) ?? workspaceOrUrl;
            }
            return workspaceOrUrl;
        }
        const validation = ValidateWorkspaceExplorerUrl(workspaceOrUrl);
        if (!validation.Valid) {
            throw new DesktopSecurityError(validation.Reason);
        }
        if (this.workspaceRegistry) {
            return this.workspaceRegistry.Upsert({
                Name: new URL(validation.Url).host,
                ExplorerUrl: validation.Url,
                SetActive: true,
            });
        }
        return {
            Id: ComputeWorkspacePartitionId(validation.Origin),
            Name: new URL(validation.Url).host,
            ExplorerUrl: validation.Url,
            ExplorerOrigin: validation.Origin,
            ApiUrl: '',
            PartitionId: ComputeWorkspacePartitionId(validation.Origin),
            LastUsedAt: new Date().toISOString(),
        };
    }

    private createTearOffUrlWindow(
        validatedPath: string,
        _fullUrl: string,
        target: ResolvedMainWindowTarget,
        title?: string
    ): ElectronBrowserWindow {
        const primary = this.screenHost.GetPrimaryDisplay().WorkArea;
        const offset = (this.tornOffUrlWindows.size + 1) * 24;
        const additionalArgs = target.Origin
            ? BuildPreloadAdditionalArguments(BuildAllowedShellOrigins(target.Origin))
            : undefined;
        const win = this.windowFactory.CreateWindow({
            Title: title ?? this.appName,
            Width: DEFAULT_TEAR_OFF_WIDTH,
            Height: DEFAULT_TEAR_OFF_HEIGHT,
            X: Math.round(primary.X + (primary.Width - DEFAULT_TEAR_OFF_WIDTH) / 2 + offset),
            Y: Math.round(primary.Y + (primary.Height - DEFAULT_TEAR_OFF_HEIGHT) / 2 + offset),
            MinWidth: DEFAULT_MAIN_WINDOW_MIN_WIDTH,
            MinHeight: DEFAULT_MAIN_WINDOW_MIN_HEIGHT,
            Resizable: true,
            ...this.buildExplorerWindowChrome(true, true),
            ...(target.PartitionId ? { Partition: target.PartitionId } : {}),
            Show: true,
            WebPreferences: {
                ...BuildPreloadWebPreferences(this.preloadScriptPath, additionalArgs),
                ...(target.PartitionId ? { Partition: target.PartitionId } : {}),
            },
        });
        this.tornOffUrlWindows.set(validatedPath, win);
        win.On('closed', () => {
            if (this.tornOffUrlWindows.get(validatedPath) === win) {
                this.tornOffUrlWindows.delete(validatedPath);
            }
        });
        return win;
    }

    private async openLocalShellRoute(hashRoute: string): Promise<void> {
        this.clearHandshakeTimer();
        this.handshakeReceived = false;
        this.handshakeFallbackActive = false;
        this.activeWorkspace = null;
        this.authAdapter?.SetActiveScope(null);
        this.onWorkspaceChanged?.(null);
        this.closeAllWorkspaceAuxiliaryWindows();

        const localTarget: ResolvedMainWindowTarget = {
            Url: this.connectScreenUrl,
            Origin: null,
            PartitionId: undefined,
            IsConnectedExplorer: false,
            Workspace: null,
        };
        const existing = this.MainWindow;
        if (existing && !this.mainWindowPartitionId && !this.mainWindowOrigin) {
            presentWindow(await this.loadMainWindow(existing, buildMainWindowLoadUrl(this.connectScreenUrl, hashRoute), false));
            return;
        }
        this.destroyMainWindowForRebind();
        await this.createMainWindowForTarget(localTarget, undefined, hashRoute);
    }

    private destroyMainWindowForRebind(): void {
        this.clearHandshakeTimer();
        const existing = this.mainWindow;
        this.mainWindow = null;
        this.mainWindowPartitionId = undefined;
        this.mainWindowOrigin = null;
        if (existing && !existing.IsDestroyed()) {
            existing.Destroy();
        }
    }

    private closeAllTornOffUrlWindows(): void {
        for (const win of this.tornOffUrlWindows.values()) {
            if (!win.IsDestroyed()) {
                win.Destroy();
            }
        }
        this.tornOffUrlWindows.clear();
    }

    private closeAllWorkspaceAuxiliaryWindows(): void {
        this.closeAllTornOffUrlWindows();
        const windows = [...this.pendingTearOffWindows.values(), ...this.tornOffDashboards.values(), ...this.secondaryWindows];
        for (const win of windows) {
            if (!win.IsDestroyed()) {
                win.Destroy();
            }
        }
        this.pendingTearOffWindows.clear();
        this.pendingTearOffDashboards.clear();
        this.tornOffDashboards.clear();
        this.secondaryWindows.clear();
    }

    private isTearOffUrlWindowId(windowId: number): boolean {
        for (const win of this.tornOffUrlWindows.values()) {
            if (!win.IsDestroyed() && win.Id === windowId) {
                return true;
            }
        }
        return false;
    }

    private collectExplorerChromeWindows(
        primaryOverlayHeightPx: number
    ): Array<{ readonly Window: ElectronBrowserWindow; readonly OverlayHeight: number }> {
        const windows: Array<{ readonly Window: ElectronBrowserWindow; readonly OverlayHeight: number }> = [];
        if (this.MainWindow) {
            windows.push({ Window: this.MainWindow, OverlayHeight: primaryOverlayHeightPx });
        }
        for (const win of this.tornOffUrlWindows.values()) {
            if (!win.IsDestroyed()) {
                windows.push({ Window: win, OverlayHeight: DesktopAppShell.TEAR_OFF_OVERLAY_TITLEBAR_HEIGHT_PX });
            }
        }
        for (const win of this.secondaryWindows) {
            if (!win.IsDestroyed()) {
                windows.push({ Window: win, OverlayHeight: primaryOverlayHeightPx });
            }
        }
        return windows;
    }

    /**
     * Toggles or opens the floating Quick Summon palette (`Option+Space` / `Alt+Space`) for
     * instant Chat and Realtime Voice interaction.
     */
    public async ToggleQuickSummon(voiceSessionActive: boolean = true): Promise<ElectronBrowserWindow> {
        this.throwIfDisposed();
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
            Title: `${this.appName} Quick Chat & Voice`,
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
     * Handles a Quick Summon or Tray Popover submission (prompt, 1-click voice talk, or exact
     * resource / thread / record jump), dismissing companion overlays and focusing the Main Window.
     * Specific resource targets always take precedence over the Inbox notification fallback.
     */
    public async SubmitQuickSummon(payload: QuickSummonSubmitPayload): Promise<void> {
        this.HideQuickSummon();
        this.trayController?.HidePopover();
        if (payload.StartVoice) {
            await this.StartVoiceCall({
                AgentId: payload.AgentId,
                AgentName: payload.AgentName,
            });
            return;
        }
        const notifId = payload.NotificationId;
        if (payload.DashboardId) {
            await this.NavigateMain({
                Route: 'dashboards',
                DashboardId: payload.DashboardId,
                ...(notifId ? { NotificationId: notifId } : {}),
            });
            return;
        }
        if (payload.ApprovalId) {
            const agentRequestPath = `/app/AI/Agent%20Requests?requestId=${encodeURIComponent(payload.ApprovalId)}`;
            await this.NavigateMain({
                Route: 'explorer',
                AppSlug: 'ai',
                WebPath: agentRequestPath,
                ApprovalId: payload.ApprovalId,
                ...(notifId ? { NotificationId: notifId } : {}),
            });
            return;
        }
        if (payload.EntityName && payload.RecordKey) {
            const validatedWebPath = payload.WebPath ? ValidateTearOffRelativePath(payload.WebPath) : undefined;
            await this.NavigateMain({
                Route: 'explorer',
                EntityName: payload.EntityName,
                RecordKey: payload.RecordKey,
                ...(validatedWebPath ? { WebPath: validatedWebPath } : {}),
                ...(notifId ? { NotificationId: notifId } : {}),
            });
            return;
        }
        if (payload.ConversationId) {
            await this.NavigateMain({
                Route: 'chat',
                ChatConversationId: payload.ConversationId,
                ...(payload.MessageId ? { MessageId: payload.MessageId } : {}),
                ...(payload.PromptText ? { PromptText: payload.PromptText } : {}),
                ...(payload.AgentId ? { AgentId: payload.AgentId } : {}),
                ...(payload.AgentName ? { AgentName: payload.AgentName } : {}),
                ...(notifId ? { NotificationId: notifId } : {}),
            });
            return;
        }
        if (payload.WebPath) {
            const validatedWebPath = ValidateTearOffRelativePath(payload.WebPath);
            const isInboxPath = validatedWebPath === '/app/inbox' || validatedWebPath.startsWith('/app/inbox/') || validatedWebPath.startsWith('/app/inbox?');
            await this.NavigateMain({
                Route: payload.Route ?? 'explorer',
                AppSlug: isInboxPath ? 'inbox' : payload.AppSlug,
                WebPath: validatedWebPath,
                ...(payload.InboxThreadKey ? { InboxThreadKey: payload.InboxThreadKey } : {}),
                ...(payload.MessageId ? { MessageId: payload.MessageId } : {}),
                ...(payload.EntityName ? { EntityName: payload.EntityName } : {}),
                ...(payload.RecordKey ? { RecordKey: payload.RecordKey } : {}),
                ...(notifId ? { NotificationId: notifId } : {}),
            });
            return;
        }
        if (payload.InboxThreadKey) {
            await this.OpenInbox(payload.InboxThreadKey, notifId, payload.MessageId);
            return;
        }
        if (payload.AppSlug && payload.AppSlug !== 'inbox') {
            await this.NavigateMain({
                Route: payload.Route ?? 'explorer',
                AppSlug: payload.AppSlug,
                ...(notifId ? { NotificationId: notifId } : {}),
            });
            return;
        }
        if (notifId) {
            await this.OpenInbox(undefined, notifId);
            return;
        }
        if (payload.AppSlug === 'inbox') {
            await this.OpenInbox();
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
            ...(payload.MessageId ? { MessageId: payload.MessageId } : {}),
            AppSlug: payload.AppSlug,
            PromptText: payload.PromptText,
            AgentId: payload.AgentId,
            AgentName: payload.AgentName,
        });
    }

    /** Routes the focused main window to the Unified Inbox (optionally focused on a specific thread key, message ID, or notification ID). */
    public async OpenInbox(threadKey?: string, notificationId?: string, messageId?: string): Promise<void> {
        this.HideQuickSummon();
        this.trayController?.HidePopover();
        const trimmedKey = typeof threadKey === 'string' && threadKey.trim().length > 0 ? threadKey.trim() : undefined;
        const trimmedNotifId =
            typeof notificationId === 'string' && notificationId.trim().length > 0 ? notificationId.trim() : undefined;
        const trimmedMsgId = typeof messageId === 'string' && messageId.trim().length > 0 ? messageId.trim() : undefined;
        const params = new URLSearchParams();
        if (trimmedKey) {
            params.set('thread', trimmedKey);
        }
        if (trimmedMsgId) {
            params.set('message', trimmedMsgId);
        }
        if (trimmedNotifId) {
            params.set('notification', trimmedNotifId);
        }
        const query = params.toString();
        const webPath = query ? `/app/inbox?${query}` : '/app/inbox';
        await this.NavigateMain({
            Route: 'explorer',
            AppSlug: 'inbox',
            WebPath: webPath,
            ...(trimmedKey ? { InboxThreadKey: trimmedKey } : {}),
            ...(trimmedMsgId ? { MessageId: trimmedMsgId } : {}),
            ...(trimmedNotifId ? { NotificationId: trimmedNotifId } : {}),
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
        const resolvedAgentName = options.AgentName ?? summary?.SelectedAgentName ?? `${this.appName} Agent`;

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
        this.isQuitting = true;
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
        this.throwIfDisposed();
        const primary = this.screenHost.GetPrimaryDisplay().WorkArea;
        const offset = (this.secondaryWindows.size + 1) * 28;
        const target = this.resolveMainWindowTarget();
        const additionalArgs = target.Origin
            ? BuildPreloadAdditionalArguments(BuildAllowedShellOrigins(target.Origin))
            : undefined;
        const win = this.windowFactory.CreateWindow({
            Title: target.Workspace?.Name ?? this.appName,
            Width: DEFAULT_MAIN_WINDOW_WIDTH,
            Height: DEFAULT_MAIN_WINDOW_HEIGHT,
            X: Math.round(primary.X + (primary.Width - DEFAULT_MAIN_WINDOW_WIDTH) / 2 + offset),
            Y: Math.round(primary.Y + (primary.Height - DEFAULT_MAIN_WINDOW_HEIGHT) / 2 + offset),
            MinWidth: DEFAULT_MAIN_WINDOW_MIN_WIDTH,
            MinHeight: DEFAULT_MAIN_WINDOW_MIN_HEIGHT,
            Resizable: true,
            ...this.buildExplorerWindowChrome(target.IsConnectedExplorer),
            ...(target.PartitionId ? { Partition: target.PartitionId } : {}),
            Show: true,
            WebPreferences: {
                ...BuildPreloadWebPreferences(this.preloadScriptPath, additionalArgs),
                ...(target.PartitionId ? { Partition: target.PartitionId } : {}),
            },
        });
        this.secondaryWindows.add(win);
        win.On('closed', () => {
            this.secondaryWindows.delete(win);
        });
        await this.loadAuxiliaryWindow(win, target.Url, target.IsConnectedExplorer);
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
        this.throwIfDisposed();
        const trimmedId = dashboardId.trim();
        if (!trimmedId) {
            throw new Error('TearOffDashboard requires a non-empty dashboardId.');
        }
        if (this.ActiveWorkspaceOrigin) {
            const relativePath = `/resource/dashboard/${encodeURIComponent(trimmedId)}`;
            await this.TearOffUrl(relativePath, options.Title ?? `Dashboard · ${trimmedId}`);
            const tearOffWin = this.tornOffUrlWindows.get(relativePath);
            if (!tearOffWin) {
                throw new Error(`Failed to open torn-off dashboard window for "${trimmedId}".`);
            }
            return tearOffWin;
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

        const win = this.windowFactory.CreateWindow({
            Title: options.Title ?? `Dashboard · ${trimmedId}`,
            Width: width,
            Height: height,
            X: x,
            Y: y,
            Resizable: true,
            ...this.buildExplorerWindowChrome(false),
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
                    AppSlug: 'ai',
                    WebPath: `/app/AI/Agent%20Requests?requestId=${encodeURIComponent(link.ApprovalId)}`,
                    EntityName: 'MJ: AI Agent Requests',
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
            case 'inbox':
                await this.OpenInbox(link.ThreadKey, link.NotificationId);
                return;
            case 'auth':
                // OAuth PKCE callbacks are exchanged exclusively in main-process KeychainAuthAdapter.
                return;
            case 'open': {
                const validatedPath = ValidateTearOffRelativePath(link.WebPath);
                await this.NavigateMain({
                    Route: 'explorer',
                    WebPath: validatedPath,
                });
                return;
            }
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
        this.clearHandshakeTimer();
        this.notificationManager?.Dispose();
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
        this.closeAllWorkspaceAuxiliaryWindows();
        if (this.pendingQuickSummonWindow && !this.pendingQuickSummonWindow.IsDestroyed()) {
            this.pendingQuickSummonWindow.Destroy();
        }
        this.pendingQuickSummonWindow = null;
        this.quickSummonPending = null;
        if (this.quickSummonWindow && !this.quickSummonWindow.IsDestroyed()) {
            this.quickSummonWindow.Destroy();
        }
        this.quickSummonWindow = null;
        this.mainWindowPending = null;
        if (this.mainWindow && !this.mainWindow.IsDestroyed()) {
            this.mainWindow.Destroy();
        }
        this.mainWindow = null;
        this.mainWindowPartitionId = undefined;
        this.mainWindowOrigin = null;
        this.notificationManager?.ClearBadgeCount();
        this.initialized = false;
    }

    private installNativeApplicationMenu(): void {
        if (!this.menuHost) {
            return;
        }
        InstallDesktopApplicationMenu(this.menuHost, {
            Platform: this.appHost.GetPlatform(),
            AppName: this.appName,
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
            OnCloseTab: () => {
                this.SendMenuAction('close-tab');
            },
            OnReopenTab: () => {
                this.SendMenuAction('reopen-tab');
            },
            OnOmnibar: () => {
                this.SendMenuAction('omnibar');
            },
            OnNavigateBack: () => {
                this.SendMenuAction('back');
            },
            OnNavigateForward: () => {
                this.SendMenuAction('forward');
            },
            OnTearOffActiveTab: () => {
                this.SendMenuAction('tear-off-active-tab');
            },
            OnSwitchWorkspace: () => {
                void this.SwitchWorkspace();
            },
            OnManageWorkspaces: () => {
                void this.ManageWorkspaces();
            },
            OnCheckForUpdates: () => {
                void this.updateAdapter?.CheckForUpdates();
            },
            OnOpenDocs: () => {
                void this.onOpenExternalUrl?.(this.docsUrl);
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
    if (state.MessageId !== undefined) {
        obj.MessageId = state.MessageId;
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
    if (state.InboxThreadKey !== undefined) {
        obj.InboxThreadKey = state.InboxThreadKey;
    }
    if (state.NotificationId !== undefined) {
        obj.NotificationId = state.NotificationId;
    }
    if (state.WebPath !== undefined) {
        obj.WebPath = state.WebPath;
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

/** Whether a page load ended because a reload or another navigation replaced it. */
function isAbortedLoad(err: Error | null): boolean {
    return err !== null && 'code' in err && err.code === 'ERR_ABORTED';
}

/** Shows and focuses a window that is still open, and returns it. */
function presentWindow(win: ElectronBrowserWindow): ElectronBrowserWindow {
    if (!win.IsDestroyed()) {
        win.Show();
        win.Focus();
    }
    return win;
}

function buildMainWindowLoadUrl(baseUrl: string, initialHash?: string): string {
    const withoutHash = baseUrl.split('#')[0];
    return initialHash ? `${withoutHash}${initialHash}` : baseUrl;
}

function buildTearOffTargetUrl(validatedPath: string, activeOrigin: string): string {
    const parsed = new URL(validatedPath, activeOrigin);
    if (parsed.origin.toLowerCase() !== activeOrigin.toLowerCase()) {
        throw new DesktopSecurityError(`Tear-off URL escaped active workspace origin "${activeOrigin}".`);
    }
    parsed.searchParams.set('mjWindowMode', 'tearoff');
    return parsed.toString();
}

function snapshotWindowBounds(win: ElectronBrowserWindow): SavedWorkspaceWindowBounds {
    const rect = win.GetBounds();
    return {
        X: Math.round(rect.X),
        Y: Math.round(rect.Y),
        Width: Math.max(1, Math.round(rect.Width)),
        Height: Math.max(1, Math.round(rect.Height)),
        ...(win.IsMaximized ? { IsMaximized: win.IsMaximized() } : {}),
    };
}

/** Serializes a {@link SavedWorkspaceEntry} into a JSON-safe IPC payload. */
export function SerializeWorkspaceEntry(entry: SavedWorkspaceEntry, activeId: string | null): JsonObject {
    const out: JsonObject = {
        Id: entry.Id,
        Name: entry.Name,
        ExplorerUrl: entry.ExplorerUrl,
        ExplorerOrigin: entry.ExplorerOrigin,
        ApiUrl: entry.ApiUrl,
        PartitionId: entry.PartitionId,
        LastUsedAt: entry.LastUsedAt,
        IsActive: entry.Id === activeId,
    };
    if (entry.BrandSnapshot) {
        const snap: JsonObject = {};
        if (entry.BrandSnapshot.DisplayName) {
            snap.DisplayName = entry.BrandSnapshot.DisplayName;
        }
        if (entry.BrandSnapshot.PrimaryHex) {
            snap.PrimaryHex = entry.BrandSnapshot.PrimaryHex;
        }
        if (entry.BrandSnapshot.AccentHex) {
            snap.AccentHex = entry.BrandSnapshot.AccentHex;
        }
        if (entry.BrandSnapshot.LogoUrl) {
            snap.LogoUrl = entry.BrandSnapshot.LogoUrl;
        }
        out.BrandSnapshot = snap;
    }
    return out;
}
