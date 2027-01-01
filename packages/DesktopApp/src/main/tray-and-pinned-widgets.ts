/**
 * @fileoverview Menu Bar / System Tray Card Grid popover (`surfaceKind: 'tray'`) and
 * Tier 1 Pinned Desktop Widgets (`surfaceKind: 'desktop-widget'`) with multi-display
 * persistence and upward `RecordOpenRequested` routing for `@memberjunction/desktop-app`.
 */

import {
    ValidateWidgetHostProps,
    type JsonObject,
    type RuntimeValue,
    type WidgetHostContext,
    type WidgetHostProps,
    type WidgetInvokeActionRequest,
    type WidgetInvokeActionResult,
    type WidgetNotifyRequest,
    type WidgetOpenRecordRequest,
    type WidgetSizeClass,
} from '@memberjunction/interactive-component-types';
import {
    IsDisplayBounds,
    type DesktopPlatform,
    type DesktopStateStore,
    type DisplayBounds,
    type ElectronBrowserWindow,
    type ElectronBrowserWindowFactory,
    type ElectronScreenHost,
    type ElectronTrayHost,
    type ElectronTrayMenuItem,
} from '../contracts/electron-host.js';
import { BuildPreloadWebPreferences } from '../preload/desktop-preload-bridge.js';

/** Default storage key for persisted pinned desktop widget placements and display bounds. */
export const DEFAULT_PINNED_WIDGETS_STORAGE_KEY = 'mj-desktop-pinned-widgets';

const DEFAULT_TRAY_POPOVER_WIDTH = 380; // Compact popover width matching tray card grid density
const DEFAULT_TRAY_POPOVER_HEIGHT = 480; // Compact popover height for 3-widget vertical stack
const DEFAULT_PINNED_WIDGET_WIDTH = 320; // Default Tier 1 desktop widget width in DIP
const DEFAULT_PINNED_WIDGET_HEIGHT = 200; // Default Tier 1 desktop widget height in DIP
const MIN_WIDGET_WIDTH = 220; // Minimum readable width for a pinned desktop widget
const MIN_WIDGET_HEIGHT = 140; // Minimum readable height for a pinned desktop widget

/** Pinning behavior for Tier 1 Pinned Desktop Widgets. */
export type DesktopWidgetPinMode = 'wallpaper' | 'floating-hud';

/** Descriptor for a single compact widget hosted inside the Tray Card Grid popover (`surfaceKind: 'tray'`). */
export interface TrayWidgetPlacement {
    readonly PlacementId: string;
    readonly ComponentName: string;
    readonly Title: string;
    readonly SizeClass: WidgetSizeClass;
    readonly SurfaceKind: 'tray';
    readonly Settings?: JsonObject;
}

/** Persisted state for a single Tier 1 Pinned Desktop Widget (`surfaceKind: 'desktop-widget'`). */
export interface PinnedDesktopWidgetConfig {
    readonly PlacementId: string;
    readonly ComponentName: string;
    readonly Title: string;
    readonly SurfaceKind: 'desktop-widget';
    readonly SizeClass: WidgetSizeClass;
    readonly PinMode: DesktopWidgetPinMode;
    readonly Bounds: DisplayBounds;
    readonly Settings?: JsonObject;
}

/** Host callbacks supplied to {@link BuildTrayWidgetHostProps} and {@link BuildPinnedWidgetHostProps}. */
export interface DesktopWidgetBridgeHandlers {
    readonly HostContext: WidgetHostContext;
    readonly OnOpenRecord: (request: WidgetOpenRecordRequest) => Promise<void> | void;
    readonly OnInvokeAction: (request: WidgetInvokeActionRequest) => Promise<WidgetInvokeActionResult>;
    readonly OnNotify: (request: WidgetNotifyRequest) => void;
    readonly OnSaveUserSettings: (placementId: string, settings: JsonObject) => Promise<void> | void;
}

/** Configuration options for {@link DesktopTrayController}. */
export interface DesktopTrayControllerOptions {
    readonly TrayHost: ElectronTrayHost;
    readonly WindowFactory: ElectronBrowserWindowFactory;
    readonly ScreenHost: ElectronScreenHost;
    /** Active desktop OS platform (`darwin`, `win32`, `linux`) controlling Menu Bar title vs Tray badge. */
    readonly Platform?: DesktopPlatform;
    /** Active brand display name used in tray tooltip, context menu labels, and popover window title. */
    readonly AppName?: string;
    readonly PreloadScriptPath?: string;
    readonly PopoverUrl?: string;
    readonly Widgets?: readonly TrayWidgetPlacement[];
    readonly KeepRunningInBackground?: boolean;
    readonly LaunchAtLogin?: boolean;
    readonly NotificationsPaused?: boolean;
    readonly OnOpenMainShell?: () => void;
    readonly OnOpenInbox?: () => void;
    readonly OnQuickSummon?: () => void;
    readonly OnStartVoiceCall?: () => void;
    readonly OnToggleKeepRunningInBackground?: (next: boolean) => void;
    readonly OnToggleLaunchAtLogin?: (next: boolean) => void;
    readonly OnTogglePauseNotifications?: (pauseOneHour: boolean) => void;
    readonly OnOpenNotificationSettings?: () => void;
    readonly OnQuitApp?: () => void;
    readonly OnRecordOpenRequested?: (request: WidgetOpenRecordRequest) => Promise<void> | void;
}

/** Default compact Tray Card Grid widget placements (`Tasks.GetMyDay`, `Approvals`, `Quick add`). */
export const DEFAULT_TRAY_WIDGET_PLACEMENTS: readonly TrayWidgetPlacement[] = Object.freeze([
    {
        PlacementId: 'tray-tasks-my-day',
        ComponentName: 'Tasks.GetMyDay',
        Title: 'My Day',
        SizeClass: 'sm',
        SurfaceKind: 'tray',
    },
    {
        PlacementId: 'tray-approvals-waiting',
        ComponentName: 'Approvals.WaitingOnMe',
        Title: 'Approvals waiting on me',
        SizeClass: 'sm',
        SurfaceKind: 'tray',
    },
    {
        PlacementId: 'tray-quick-add',
        ComponentName: 'Core.QuickAdd',
        Title: 'Quick add',
        SizeClass: 'sm',
        SurfaceKind: 'tray',
    },
]);

/**
 * Builds and validates canonical {@link WidgetHostProps} for a Tray Card Grid placement
 * (`surface: 'tray'`, `componentRole: 'widget'`).
 */
export function BuildTrayWidgetHostProps(
    placement: TrayWidgetPlacement,
    handlers: DesktopWidgetBridgeHandlers
): WidgetHostProps {
    const props: WidgetHostProps = {
        componentRole: 'widget',
        surface: 'tray',
        placementId: placement.PlacementId,
        sizeClass: placement.SizeClass,
        hostContext: { ...handlers.HostContext, isCompact: true },
        userSettings: placement.Settings ?? {},
        onOpenRecord: handlers.OnOpenRecord,
        onInvokeAction: handlers.OnInvokeAction,
        onNotify: handlers.OnNotify,
        onSaveUserSettings: (settings) => handlers.OnSaveUserSettings(placement.PlacementId, settings),
    };
    const validation = ValidateWidgetHostProps(props);
    if (!validation.valid) {
        throw new Error(`Invalid tray WidgetHostProps: ${validation.errors.join('; ')}`);
    }
    return props;
}

/**
 * Builds and validates canonical {@link WidgetHostProps} for a Tier 1 Pinned Desktop Widget
 * (`surface: 'desktop-widget'`, `componentRole: 'widget'`).
 */
export function BuildPinnedWidgetHostProps(
    widget: PinnedDesktopWidgetConfig,
    handlers: DesktopWidgetBridgeHandlers
): WidgetHostProps {
    const props: WidgetHostProps = {
        componentRole: 'widget',
        surface: 'desktop-widget',
        placementId: widget.PlacementId,
        sizeClass: widget.SizeClass,
        hostContext: { ...handlers.HostContext, isCompact: true },
        userSettings: widget.Settings ?? {},
        onOpenRecord: handlers.OnOpenRecord,
        onInvokeAction: handlers.OnInvokeAction,
        onNotify: handlers.OnNotify,
        onSaveUserSettings: (settings) => handlers.OnSaveUserSettings(widget.PlacementId, settings),
    };
    const validation = ValidateWidgetHostProps(props);
    if (!validation.valid) {
        throw new Error(`Invalid desktop-widget WidgetHostProps: ${validation.errors.join('; ')}`);
    }
    return props;
}

/**
 * Manages the macOS Menu Bar / Windows-Linux System Tray Card Grid popover window
 * (`surfaceKind: 'tray'`) and routes upward `RecordOpenRequested` intents to the main shell.
 */
export class DesktopTrayController {
    private readonly trayHost: ElectronTrayHost;
    private readonly windowFactory: ElectronBrowserWindowFactory;
    private readonly screenHost: ElectronScreenHost;
    private readonly platform: DesktopPlatform;
    private readonly appName: string;
    private readonly preloadScriptPath?: string;
    private readonly popoverUrl: string;
    private readonly widgets: TrayWidgetPlacement[];
    private readonly onOpenMainShell?: () => void;
    private readonly onOpenInbox?: () => void;
    private readonly onQuickSummon?: () => void;
    private readonly onStartVoiceCall?: () => void;
    private readonly onToggleKeepRunningInBackground?: (next: boolean) => void;
    private readonly onToggleLaunchAtLogin?: (next: boolean) => void;
    private readonly onTogglePauseNotifications?: (pauseOneHour: boolean) => void;
    private readonly onOpenNotificationSettings?: () => void;
    private readonly onQuitApp?: () => void;
    private readonly onRecordOpenRequested?: (request: WidgetOpenRecordRequest) => Promise<void> | void;

    private popoverWindow: ElectronBrowserWindow | null = null;
    private readonly unsubscribers: Array<() => void> = [];
    private inboxAvailable = true;
    private unreadCount = 0;
    private keepRunningInBackground: boolean;
    private launchAtLogin: boolean;
    private notificationsPaused: boolean;
    private initialized = false;

    constructor(options: DesktopTrayControllerOptions) {
        this.trayHost = options.TrayHost;
        this.windowFactory = options.WindowFactory;
        this.screenHost = options.ScreenHost;
        this.platform = options.Platform ?? (typeof process !== 'undefined' && process.platform === 'darwin' ? 'darwin' : typeof process !== 'undefined' && process.platform === 'win32' ? 'win32' : 'linux');
        this.appName = options.AppName?.trim() || 'MemberJunction';
        this.preloadScriptPath = options.PreloadScriptPath;
        this.popoverUrl = options.PopoverUrl ?? 'app://mj-shell/tray.html';
        this.widgets = [...(options.Widgets ?? DEFAULT_TRAY_WIDGET_PLACEMENTS)];
        this.keepRunningInBackground = options.KeepRunningInBackground ?? true;
        this.launchAtLogin = options.LaunchAtLogin ?? false;
        this.notificationsPaused = options.NotificationsPaused ?? false;
        this.onOpenMainShell = options.OnOpenMainShell;
        this.onOpenInbox = options.OnOpenInbox;
        this.onQuickSummon = options.OnQuickSummon;
        this.onStartVoiceCall = options.OnStartVoiceCall;
        this.onToggleKeepRunningInBackground = options.OnToggleKeepRunningInBackground;
        this.onToggleLaunchAtLogin = options.OnToggleLaunchAtLogin;
        this.onTogglePauseNotifications = options.OnTogglePauseNotifications;
        this.onOpenNotificationSettings = options.OnOpenNotificationSettings;
        this.onQuitApp = options.OnQuitApp;
        this.onRecordOpenRequested = options.OnRecordOpenRequested;
    }

    /** Returns the current unread notification count reflected on the tray icon/title. */
    public get UnreadCount(): number {
        return this.unreadCount;
    }

    /** Returns the live tray popover window handle, if created and not destroyed. */
    public get PopoverWindow(): ElectronBrowserWindow | null {
        return this.popoverWindow && !this.popoverWindow.IsDestroyed() ? this.popoverWindow : null;
    }

    /** Returns the configured Tray Card Grid widget placements. */
    public get Widgets(): readonly TrayWidgetPlacement[] {
        return this.widgets;
    }

    /** Returns `true` when the tray popover window is currently open and visible. */
    public get IsPopoverVisible(): boolean {
        return Boolean(this.popoverWindow && !this.popoverWindow.IsDestroyed() && this.popoverWindow.IsVisible());
    }

    /** Returns `true` when the native OS tray icon has been initialized and is active. */
    public get IsActive(): boolean {
        return this.initialized && (this.trayHost.IsActive?.() ?? true);
    }

    /** Initializes the OS tray tooltip, context menu, and click-to-toggle handler. */
    public Initialize(): void {
        this.initialized = true;
        this.applyUnreadVisuals();
        this.trayHost.SetContextMenu(this.buildContextMenuItems());
        this.unsubscribers.push(
            this.trayHost.OnClick((bounds) => {
                void this.TogglePopover(bounds);
            })
        );
    }

    /**
     * Updates the live unread notification badge across macOS Menu Bar (`tray.setTitle`),
     * Windows/Linux badged tray icon (`SetUnreadBadge`), and tray tooltip (`${appName} — N unread`).
     */
    public SetUnreadCount(count: number): number {
        const clamped = Math.max(0, Math.floor(Number.isFinite(count) ? count : 0));
        this.unreadCount = clamped;
        if (this.initialized) {
            this.applyUnreadVisuals();
        }
        return clamped;
    }

    /** Updates tray context-menu resident/pause toggle states and refreshes the native menu. */
    public SetResidentMenuState(state: {
        readonly KeepRunningInBackground?: boolean;
        readonly LaunchAtLogin?: boolean;
        readonly NotificationsPaused?: boolean;
    }): void {
        let changed = false;
        if (
            state.KeepRunningInBackground !== undefined &&
            state.KeepRunningInBackground !== this.keepRunningInBackground
        ) {
            this.keepRunningInBackground = state.KeepRunningInBackground;
            changed = true;
        }
        if (state.LaunchAtLogin !== undefined && state.LaunchAtLogin !== this.launchAtLogin) {
            this.launchAtLogin = state.LaunchAtLogin;
            changed = true;
        }
        if (
            state.NotificationsPaused !== undefined &&
            state.NotificationsPaused !== this.notificationsPaused
        ) {
            this.notificationsPaused = state.NotificationsPaused;
            changed = true;
        }
        if (changed && this.initialized) {
            this.trayHost.SetContextMenu(this.buildContextMenuItems());
        }
    }

    private applyUnreadVisuals(): void {
        const tooltip =
            this.unreadCount > 0 ? `${this.appName} — ${this.unreadCount} unread` : this.appName;
        this.trayHost.SetToolTip(tooltip);
        if (this.platform === 'darwin') {
            const titleText =
                this.unreadCount > 0 ? (this.unreadCount > 99 ? '99+' : String(this.unreadCount)) : '';
            this.trayHost.SetTitle?.(titleText);
        }
        this.trayHost.SetUnreadBadge?.(this.unreadCount);
    }

    /**
     * Shows or hides the "Open Inbox" tray context-menu entry based on whether the connected
     * workspace exposes the Unified Inbox application (`/app/inbox`).
     */
    public SetInboxAvailable(available: boolean): void {
        if (this.inboxAvailable === available) {
            return;
        }
        this.inboxAvailable = available;
        if (this.initialized) {
            this.trayHost.SetContextMenu(this.buildContextMenuItems());
        }
    }

    private buildContextMenuItems(): ElectronTrayMenuItem[] {
        return [
            ...(this.onStartVoiceCall
                ? [
                      {
                          Id: 'tray-talk-to-agent',
                          Label: 'Talk to Agent',
                          OnClick: () => this.onStartVoiceCall?.(),
                      },
                  ]
                : []),
            ...(this.onQuickSummon
                ? [
                      {
                          Id: 'tray-quick-summon',
                          Label: 'Quick Summon',
                          OnClick: () => this.onQuickSummon?.(),
                      },
                  ]
                : []),
            ...(this.onOpenInbox && this.inboxAvailable
                ? [
                      {
                          Id: 'tray-open-inbox',
                          Label: 'Open Inbox',
                          OnClick: () => this.onOpenInbox?.(),
                      },
                  ]
                : []),
            {
                Id: 'tray-toggle-popover',
                Label: 'Open Companion Popover',
                OnClick: () => void this.TogglePopover(),
            },
            {
                Id: 'tray-open-main',
                Label: `Open ${this.appName} Window`,
                OnClick: () => this.onOpenMainShell?.(),
            },
            ...(this.onTogglePauseNotifications ||
            this.onToggleKeepRunningInBackground ||
            this.onToggleLaunchAtLogin ||
            this.onOpenNotificationSettings
                ? [{ Id: 'tray-sep-settings', Label: '', Type: 'separator' as const }]
                : []),
            ...(this.onTogglePauseNotifications
                ? [
                      {
                          Id: 'tray-toggle-pause-notifications',
                          Label: this.notificationsPaused
                              ? 'Resume Notifications'
                              : 'Pause Notifications (1h)',
                          OnClick: () => this.onTogglePauseNotifications?.(!this.notificationsPaused),
                      },
                  ]
                : []),
            ...(this.onToggleKeepRunningInBackground
                ? [
                      {
                          Id: 'tray-keep-running-background',
                          Label: 'Keep Running in Background',
                          Type: 'checkbox' as const,
                          Checked: this.keepRunningInBackground,
                          OnClick: () =>
                              this.onToggleKeepRunningInBackground?.(!this.keepRunningInBackground),
                      },
                  ]
                : []),
            ...(this.onToggleLaunchAtLogin
                ? [
                      {
                          Id: 'tray-launch-at-login',
                          Label: 'Start at Login',
                          Type: 'checkbox' as const,
                          Checked: this.launchAtLogin,
                          OnClick: () => this.onToggleLaunchAtLogin?.(!this.launchAtLogin),
                      },
                  ]
                : []),
            ...(this.onOpenNotificationSettings
                ? [
                      {
                          Id: 'tray-open-notification-settings',
                          Label: 'OS Notification Settings...',
                          OnClick: () => this.onOpenNotificationSettings?.(),
                      },
                  ]
                : []),
            ...(this.onQuitApp
                ? [
                      { Id: 'tray-sep-quit', Label: '', Type: 'separator' as const },
                      {
                          Id: 'tray-quit',
                          Label: `Quit ${this.appName}`,
                          OnClick: () => this.onQuitApp?.(),
                      },
                  ]
                : []),
        ];
    }

    /** Opens or hides the tray popover anchored near the tray icon bounds. */
    public async TogglePopover(trayBounds?: DisplayBounds): Promise<boolean> {
        if (this.IsPopoverVisible) {
            this.HidePopover();
            return false;
        }
        await this.ShowPopover(trayBounds);
        return true;
    }

    /** Creates (if needed) and shows the frameless tray Card Grid popover window. */
    public async ShowPopover(trayBounds?: DisplayBounds): Promise<ElectronBrowserWindow> {
        const anchor = trayBounds ?? this.trayHost.GetBounds?.() ?? this.screenHost.GetPrimaryDisplay().WorkArea;
        const targetBounds = this.computePopoverBounds(anchor);

        if (!this.popoverWindow || this.popoverWindow.IsDestroyed()) {
            this.popoverWindow = this.windowFactory.CreateWindow({
                Title: `${this.appName} Tray`,
                Width: targetBounds.Width,
                Height: targetBounds.Height,
                X: targetBounds.X,
                Y: targetBounds.Y,
                Frame: false,
                Transparent: true,
                HasShadow: true,
                AlwaysOnTop: true,
                AlwaysOnTopLevel: 'floating',
                SkipTaskbar: true,
                Resizable: false,
                Show: false,
                WebPreferences: BuildPreloadWebPreferences(this.preloadScriptPath),
            });
            this.popoverWindow.On('blur', () => this.HidePopover());
            await this.popoverWindow.LoadURL(this.popoverUrl);
        } else {
            this.popoverWindow.SetBounds(targetBounds);
        }

        this.popoverWindow.Show();
        this.popoverWindow.Focus();
        return this.popoverWindow;
    }

    /** Hides the tray popover without destroying its cached state. */
    public HidePopover(): void {
        if (this.popoverWindow && !this.popoverWindow.IsDestroyed()) {
            this.popoverWindow.Hide();
        }
    }

    /** Emits an upward `RecordOpenRequested` intent from a tray widget and hides the popover. */
    public async HandleRecordOpenRequested(request: WidgetOpenRecordRequest): Promise<void> {
        this.HidePopover();
        this.onOpenMainShell?.();
        await this.onRecordOpenRequested?.(request);
    }

    /** Destroys tray listeners, popover window, and native tray icon. */
    public Dispose(): void {
        for (const unsub of this.unsubscribers) {
            unsub();
        }
        this.unsubscribers.length = 0;
        if (this.popoverWindow && !this.popoverWindow.IsDestroyed()) {
            this.popoverWindow.Destroy();
        }
        this.popoverWindow = null;
        this.trayHost.Destroy();
    }

    private computePopoverBounds(anchor: DisplayBounds): DisplayBounds {
        const display = this.screenHost.GetDisplayMatching(anchor);
        const work = display.WorkArea;
        const x = clampCoordinate(
            Math.round(anchor.X + anchor.Width / 2 - DEFAULT_TRAY_POPOVER_WIDTH / 2),
            work.X,
            work.X + work.Width - DEFAULT_TRAY_POPOVER_WIDTH
        );
        const y = clampCoordinate(
            anchor.Y <= work.Y + work.Height / 2 ? anchor.Y + anchor.Height : anchor.Y - DEFAULT_TRAY_POPOVER_HEIGHT,
            work.Y,
            work.Y + work.Height - DEFAULT_TRAY_POPOVER_HEIGHT
        );
        return {
            X: x,
            Y: y,
            Width: DEFAULT_TRAY_POPOVER_WIDTH,
            Height: DEFAULT_TRAY_POPOVER_HEIGHT,
            DisplayId: display.Id,
        };
    }
}

/** Configuration options for {@link PinnedDesktopWidgetsManager}. */
export interface PinnedDesktopWidgetsManagerOptions {
    readonly WindowFactory: ElectronBrowserWindowFactory;
    readonly ScreenHost: ElectronScreenHost;
    readonly StateStore: DesktopStateStore;
    readonly PreloadScriptPath?: string;
    readonly StorageKey?: string;
    readonly WidgetBaseUrl?: string;
    readonly OnRecordOpenRequested?: (request: WidgetOpenRecordRequest) => Promise<void> | void;
}

/** Runtime handle for a live pinned desktop widget window. */
export interface LivePinnedWidgetEntry {
    readonly Config: PinnedDesktopWidgetConfig;
    readonly Window: ElectronBrowserWindow;
}

/**
 * Tier 1 Pinned Desktop Widgets controller managing frameless, translucent desktop-level
 * windows (`surfaceKind: 'desktop-widget'`) with `wallpaper` / `floating-hud` pin modes,
 * multi-display coordinate persistence, disconnected-display clamping, and upward
 * `RecordOpenRequested` routing.
 */
export class PinnedDesktopWidgetsManager {
    private readonly windowFactory: ElectronBrowserWindowFactory;
    private readonly screenHost: ElectronScreenHost;
    private readonly stateStore: DesktopStateStore;
    private readonly preloadScriptPath?: string;
    private readonly storageKey: string;
    private readonly widgetBaseUrl: string;
    private readonly onRecordOpenRequested?: (request: WidgetOpenRecordRequest) => Promise<void> | void;

    private readonly widgetsByPlacementId = new Map<string, LivePinnedWidgetEntry>();
    private readonly changeListeners = new Set<(placementId: string, event: 'pinned' | 'unpinned' | 'closed') => void>();

    constructor(options: PinnedDesktopWidgetsManagerOptions) {
        this.windowFactory = options.WindowFactory;
        this.screenHost = options.ScreenHost;
        this.stateStore = options.StateStore;
        this.preloadScriptPath = options.PreloadScriptPath;
        this.storageKey = options.StorageKey ?? DEFAULT_PINNED_WIDGETS_STORAGE_KEY;
        this.widgetBaseUrl = options.WidgetBaseUrl ?? 'app://mj-shell/widget.html';
        this.onRecordOpenRequested = options.OnRecordOpenRequested;
    }

    /** Returns all currently pinned desktop widgets and their live window handles. */
    public ListPinnedWidgets(): readonly LivePinnedWidgetEntry[] {
        return Array.from(this.widgetsByPlacementId.values());
    }

    /** Returns a single pinned widget entry by `placementId`, if mounted. */
    public GetPinnedWidget(placementId: string): LivePinnedWidgetEntry | undefined {
        return this.widgetsByPlacementId.get(placementId);
    }

    /** Subscribes to pinned widget lifecycle changes (`'pinned'`, `'unpinned'`, `'closed'`). */
    public OnWidgetChanged(
        listener: (placementId: string, event: 'pinned' | 'unpinned' | 'closed') => void
    ): () => void {
        this.changeListeners.add(listener);
        return () => {
            this.changeListeners.delete(listener);
        };
    }

    /**
     * Pins a widget onto the desktop (`surfaceKind: 'desktop-widget'`), normalizing its
     * bounds onto a valid connected monitor and persisting multi-display coordinates.
     */
    public async PinWidget(config: Omit<PinnedDesktopWidgetConfig, 'SurfaceKind'> & { SurfaceKind?: 'desktop-widget' }): Promise<LivePinnedWidgetEntry> {
        const normalizedBounds = this.resolveBoundsForAvailableDisplays(config.Bounds);
        const normalizedConfig: PinnedDesktopWidgetConfig = {
            ...config,
            SurfaceKind: 'desktop-widget',
            Bounds: normalizedBounds,
        };

        const existing = this.widgetsByPlacementId.get(normalizedConfig.PlacementId);
        if (existing && !existing.Window.IsDestroyed()) {
            existing.Window.SetBounds(normalizedBounds);
            existing.Window.SetAlwaysOnTop(
                normalizedConfig.PinMode === 'floating-hud',
                normalizedConfig.PinMode === 'floating-hud' ? 'floating' : 'desktop'
            );
            const updatedEntry: LivePinnedWidgetEntry = { Config: normalizedConfig, Window: existing.Window };
            this.widgetsByPlacementId.set(normalizedConfig.PlacementId, updatedEntry);
            await this.PersistPinnedWidgets();
            return updatedEntry;
        }

        const win = this.windowFactory.CreateWindow({
            Title: normalizedConfig.Title,
            Width: normalizedBounds.Width,
            Height: normalizedBounds.Height,
            X: normalizedBounds.X,
            Y: normalizedBounds.Y,
            Frame: false,
            Transparent: true,
            AlwaysOnTop: normalizedConfig.PinMode === 'floating-hud',
            AlwaysOnTopLevel: normalizedConfig.PinMode === 'floating-hud' ? 'floating' : 'desktop',
            SkipTaskbar: true,
            Resizable: true,
            Show: true,
            WebPreferences: BuildPreloadWebPreferences(this.preloadScriptPath),
        });

        win.On('move', () => {
            void this.syncWindowBounds(normalizedConfig.PlacementId);
        });
        win.On('resize', () => {
            void this.syncWindowBounds(normalizedConfig.PlacementId);
        });
        win.On('closed', () => {
            if (this.widgetsByPlacementId.delete(normalizedConfig.PlacementId)) {
                this.emitWidgetChanged(normalizedConfig.PlacementId, 'closed');
            }
        });

        const widgetUrl = `${this.widgetBaseUrl}#/widget/${encodeURIComponent(normalizedConfig.PlacementId)}`;
        await win.LoadURL(widgetUrl);
        win.Show();

        const entry: LivePinnedWidgetEntry = { Config: normalizedConfig, Window: win };
        this.widgetsByPlacementId.set(normalizedConfig.PlacementId, entry);
        await this.PersistPinnedWidgets();
        this.emitWidgetChanged(normalizedConfig.PlacementId, 'pinned');
        return entry;
    }

    /** Switches an already-pinned widget between `'wallpaper'` and `'floating-hud'` modes. */
    public async SetPinMode(placementId: string, pinMode: DesktopWidgetPinMode): Promise<boolean> {
        const entry = this.widgetsByPlacementId.get(placementId);
        if (!entry || entry.Window.IsDestroyed()) {
            return false;
        }
        entry.Window.SetAlwaysOnTop(pinMode === 'floating-hud', pinMode === 'floating-hud' ? 'floating' : 'desktop');
        this.widgetsByPlacementId.set(placementId, {
            Config: { ...entry.Config, PinMode: pinMode },
            Window: entry.Window,
        });
        await this.PersistPinnedWidgets();
        return true;
    }

    /** Unpins and destroys a pinned desktop widget window and updates persisted coordinates. */
    public async UnpinWidget(placementId: string): Promise<boolean> {
        const entry = this.widgetsByPlacementId.get(placementId);
        if (!entry) {
            return false;
        }
        this.widgetsByPlacementId.delete(placementId);
        if (!entry.Window.IsDestroyed()) {
            entry.Window.Destroy();
        }
        await this.PersistPinnedWidgets();
        this.emitWidgetChanged(placementId, 'unpinned');
        return true;
    }

    /** Persists all pinned widget configs and multi-display bounds via {@link DesktopStateStore}. */
    public async PersistPinnedWidgets(): Promise<void> {
        const configs = Array.from(this.widgetsByPlacementId.values()).map((entry) => entry.Config);
        await this.stateStore.WriteItem(this.storageKey, JSON.stringify(configs));
    }

    /** Restores persisted pinned desktop widgets across app restarts onto connected displays. */
    public async RestorePinnedWidgets(): Promise<readonly LivePinnedWidgetEntry[]> {
        const raw = await this.stateStore.ReadItem(this.storageKey);
        if (!raw) {
            return [];
        }
        const configs = parsePinnedWidgetsJson(raw);
        const restored: LivePinnedWidgetEntry[] = [];
        for (const cfg of configs) {
            restored.push(await this.PinWidget(cfg));
        }
        return restored;
    }

    /** Routes an upward `RecordOpenRequested` intent from a pinned widget to the main shell. */
    public async EmitRecordOpenRequested(placementId: string, request: WidgetOpenRecordRequest): Promise<void> {
        if (!this.widgetsByPlacementId.has(placementId)) {
            throw new Error(`Unknown pinned widget placement "${placementId}" emitted RecordOpenRequested.`);
        }
        await this.onRecordOpenRequested?.(request);
    }

    /** Destroys all live pinned widget windows without clearing persisted state. */
    public Dispose(): void {
        for (const entry of this.widgetsByPlacementId.values()) {
            if (!entry.Window.IsDestroyed()) {
                entry.Window.Destroy();
            }
        }
        this.widgetsByPlacementId.clear();
        this.changeListeners.clear();
    }

    private emitWidgetChanged(placementId: string, event: 'pinned' | 'unpinned' | 'closed'): void {
        for (const listener of this.changeListeners) {
            listener(placementId, event);
        }
    }

    private async syncWindowBounds(placementId: string): Promise<void> {
        const entry = this.widgetsByPlacementId.get(placementId);
        if (!entry || entry.Window.IsDestroyed()) {
            return;
        }
        const currentBounds = entry.Window.GetBounds();
        const display = this.screenHost.GetDisplayMatching(currentBounds);
        const updatedConfig: PinnedDesktopWidgetConfig = {
            ...entry.Config,
            Bounds: {
                ...currentBounds,
                DisplayId: display.Id,
                ScaleFactor: display.ScaleFactor,
            },
        };
        this.widgetsByPlacementId.set(placementId, {
            Config: updatedConfig,
            Window: entry.Window,
        });
        await this.PersistPinnedWidgets();
    }

    private resolveBoundsForAvailableDisplays(requested: DisplayBounds): DisplayBounds {
        const displays = this.screenHost.GetAllDisplays();
        const width = Math.max(MIN_WIDGET_WIDTH, requested.Width || DEFAULT_PINNED_WIDGET_WIDTH);
        const height = Math.max(MIN_WIDGET_HEIGHT, requested.Height || DEFAULT_PINNED_WIDGET_HEIGHT);

        const targetDisplay =
            (requested.DisplayId ? displays.find((d) => d.Id === requested.DisplayId) : undefined) ??
            this.screenHost.GetDisplayMatching(requested) ??
            this.screenHost.GetPrimaryDisplay();

        const work = targetDisplay.WorkArea;
        const clampedWidth = Math.min(width, work.Width);
        const clampedHeight = Math.min(height, work.Height);
        const clampedX = clampCoordinate(requested.X, work.X, work.X + work.Width - clampedWidth);
        const clampedY = clampCoordinate(requested.Y, work.Y, work.Y + work.Height - clampedHeight);

        return {
            X: clampedX,
            Y: clampedY,
            Width: clampedWidth,
            Height: clampedHeight,
            DisplayId: targetDisplay.Id,
            ScaleFactor: targetDisplay.ScaleFactor,
        };
    }
}

function clampCoordinate(value: number, min: number, max: number): number {
    if (max < min) {
        return min;
    }
    return Math.min(max, Math.max(min, Math.round(value)));
}

function parsePinnedWidgetsJson(raw: string): PinnedDesktopWidgetConfig[] {
    try {
        const parsed = JSON.parse(raw) as RuntimeValue;
        if (!Array.isArray(parsed)) {
            return [];
        }
        const valid: PinnedDesktopWidgetConfig[] = [];
        for (const item of parsed) {
            if (typeof item !== 'object' || item === null || Array.isArray(item)) {
                continue;
            }
            const placementId = Reflect.get(item, 'PlacementId');
            const componentName = Reflect.get(item, 'ComponentName');
            const title = Reflect.get(item, 'Title');
            const sizeClass = Reflect.get(item, 'SizeClass');
            const pinMode = Reflect.get(item, 'PinMode');
            const bounds = Reflect.get(item, 'Bounds');
            const settings = Reflect.get(item, 'Settings');
            if (
                typeof placementId === 'string' &&
                typeof componentName === 'string' &&
                typeof title === 'string' &&
                typeof sizeClass === 'string' &&
                (pinMode === 'wallpaper' || pinMode === 'floating-hud') &&
                IsDisplayBounds(bounds)
            ) {
                valid.push({
                    PlacementId: placementId,
                    ComponentName: componentName,
                    Title: title,
                    SurfaceKind: 'desktop-widget',
                    SizeClass: sizeClass,
                    PinMode: pinMode,
                    Bounds: bounds,
                    ...(typeof settings === 'object' && settings !== null && !Array.isArray(settings)
                        ? { Settings: settings as JsonObject }
                        : {}),
                });
            }
        }
        return valid;
    } catch {
        return [];
    }
}
