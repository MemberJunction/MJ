/**
 * @fileoverview Strongly typed Electron runtime host contracts and persistent state store
 * abstractions for `@memberjunction/desktop-app`.
 *
 * Isolating Electron APIs behind typed host interfaces keeps production Electron wiring
 * 1:1 compatible with headless Linux/macOS/Windows CI Vitest suites without triggering
 * native Electron binary downloads.
 */

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path, { type PlatformPath } from 'node:path';
import type { JsonObject, JsonValue, RuntimeValue } from '@memberjunction/interactive-component-types';

/** Subset of `node:path` used for platform-aware directory containment checks. */
export type PathContainmentOps = Pick<PlatformPath, 'dirname' | 'isAbsolute' | 'join' | 'relative' | 'resolve' | 'sep'>;

/**
 * Platform-aware directory containment guard that works identically on POSIX (`/`) and
 * Windows (`\`, drive letters). Rejects sibling-prefix tricks, `..` traversal, and cross-drive paths.
 */
export function IsPathContainedInDirectory(
    baseDirectory: string,
    candidatePath: string,
    pathOps: Pick<PlatformPath, 'isAbsolute' | 'relative' | 'resolve' | 'sep'> = path,
    allowEqual = true
): boolean {
    const resolvedBase = pathOps.resolve(baseDirectory);
    const resolvedCandidate = pathOps.resolve(candidatePath);
    const rel = pathOps.relative(resolvedBase, resolvedCandidate);
    if (rel === '') {
        return allowEqual;
    }
    if (rel === '..' || rel.startsWith(`..${pathOps.sep}`) || pathOps.isAbsolute(rel)) {
        return false;
    }
    return true;
}

/** Supported desktop operating system platforms matching Node `process.platform`. */
export type DesktopPlatform = 'darwin' | 'win32' | 'linux';

/** Rectangular screen or window bounds in logical DIP coordinates. */
export interface DisplayBounds {
    X: number;
    Y: number;
    Width: number;
    Height: number;
    ScaleFactor?: number;
    DisplayId?: string;
}

/** Connected monitor descriptor surfaced by {@link ElectronScreenHost}. */
export interface ElectronDisplay {
    Id: string;
    Bounds: DisplayBounds;
    WorkArea: DisplayBounds;
    ScaleFactor: number;
}

/** Screen and multi-display geometry host abstraction. */
export interface ElectronScreenHost {
    GetAllDisplays(): readonly ElectronDisplay[];
    GetPrimaryDisplay(): ElectronDisplay;
    GetDisplayMatching(bounds: DisplayBounds): ElectronDisplay;
    GetCursorScreenPoint?(): { readonly X: number; readonly Y: number } | undefined;
    OnDisplayMetricsChanged?(
        listener: (display: ElectronDisplay, changedMetrics: readonly string[]) => void
    ): () => void;
}

/** Electron `app.getPath(name)` path categories used by the desktop shell. */
export type ElectronAppPathName = 'userData' | 'appData' | 'temp' | 'logs' | 'home';

/** Electron `app.relaunch(options)` parameters. */
export interface ElectronRelaunchOptions {
    Args?: readonly string[];
    ExecPath?: string;
}

/** Typed lifecycle event names emitted by {@link ElectronAppHost}. */
export type ElectronAppEventName =
    | 'ready'
    | 'window-all-closed'
    | 'activate'
    | 'before-quit'
    | 'will-quit'
    | 'open-url'
    | 'second-instance';

/** Payload delivered to `open-url` or `second-instance` listeners. */
export interface ElectronAppEventPayload {
    Url?: string;
    Argv?: readonly string[];
    WorkingDirectory?: string;
}

/** Login-item startup state reported by Electron `app.getLoginItemSettings()`. */
export interface DesktopLoginItemSettings {
    readonly OpenAtLogin: boolean;
    readonly OpenAsHidden?: boolean;
    readonly WasOpenedAtLogin?: boolean;
    readonly WasOpenedAsHidden?: boolean;
}

/** Input options passed to Electron `app.setLoginItemSettings()`. */
export interface DesktopLoginItemSettingsInput {
    readonly OpenAtLogin: boolean;
    readonly OpenAsHidden?: boolean;
    readonly Args?: readonly string[];
}

/** Minimal typed `Electron.app` host interface. */
export interface ElectronAppHost {
    GetVersion(): string;
    GetPlatform(): DesktopPlatform;
    GetPath(name: ElectronAppPathName): string;
    IsPackaged(): boolean;
    GetLocale(): string;
    SetAsDefaultProtocolClient(protocol: string): boolean;
    /** Sets Windows AppUserModelID before creating windows/toasts so Windows 10/11 notifications render cleanly. */
    SetAppUserModelId?(appId: string): void;
    /** Reads OS Launch-at-Login status (`app.getLoginItemSettings`), forwarding `Args` on Windows for accurate lookup. */
    GetLoginItemSettings?(options?: { readonly Args?: readonly string[] }): DesktopLoginItemSettings;
    /** Updates OS Launch-at-Login settings (`app.setLoginItemSettings`). */
    SetLoginItemSettings?(settings: DesktopLoginItemSettingsInput): void;
    /** Raises the application to the foreground (e.g. `app.focus({ steal: true })` on macOS). */
    Focus?(options?: { readonly Steal?: boolean }): void;
    RequestSingleInstanceLock?(): boolean;
    SetBadgeCount?(count: number): boolean;
    GetBadgeCount?(): number;
    Quit(): void;
    Relaunch(options?: ElectronRelaunchOptions): void;
    WhenReady(): Promise<void>;
    On(event: ElectronAppEventName, listener: (payload?: ElectronAppEventPayload) => void): () => void;
}

/** Security-hardened BrowserWindow `webPreferences` configuration. */
export interface ElectronWebPreferences {
    readonly ContextIsolation: true;
    readonly NodeIntegration: false;
    readonly Sandbox: true;
    readonly WebSecurity: true;
    readonly AllowRunningInsecureContent: false;
    readonly Preload?: string;
    readonly AdditionalArguments?: readonly string[];
    readonly Partition?: string;
}

/** Native Windows/Linux `titleBarOverlay` visual configuration matching Electron's BrowserWindow API. */
export interface ElectronTitleBarOverlayOptions {
    // case-violation-ok-legacy-back-compat: mirrors Electron TitleBarOverlayOptions API
    readonly color: string;
    // case-violation-ok-legacy-back-compat: mirrors Electron TitleBarOverlayOptions API
    readonly symbolColor: string;
    // case-violation-ok-legacy-back-compat: mirrors Electron TitleBarOverlayOptions API
    readonly height?: number;
}

/** Details emitted on `webContents` `did-fail-load` events. */
export interface ElectronDidFailLoadDetails {
    readonly ErrorCode: number;
    readonly ErrorDescription: string;
    readonly ValidatedUrl: string;
    readonly IsMainFrame: boolean;
}

/** Context metadata emitted on `webContents` `context-menu` events. */
export interface ElectronContextMenuParams {
    readonly SelectionText?: string;
    readonly IsEditable?: boolean;
    readonly LinkUrl?: string;
    readonly MisspelledWord?: string;
    readonly DictionarySuggestions?: readonly string[];
    readonly X?: number;
    readonly Y?: number;
}

/** Native window visual style mode for custom Electron titlebars and HUDs. */
export type ElectronTitleBarStyle = 'default' | 'hidden' | 'hiddenInset' | 'customButtonsOnHover';

/** Electron `setAlwaysOnTop` window level hint. */
export type ElectronAlwaysOnTopLevel = 'normal' | 'floating' | 'torn-off-menu' | 'modal-panel' | 'desktop';

/** BrowserWindow creation options passed to {@link ElectronBrowserWindowFactory}. */
export interface ElectronBrowserWindowOptions {
    Title: string;
    Width: number;
    Height: number;
    X?: number;
    Y?: number;
    MinWidth?: number;
    MinHeight?: number;
    Frame?: boolean;
    TitleBarStyle?: ElectronTitleBarStyle;
    readonly TitleBarOverlay?: ElectronTitleBarOverlayOptions | boolean;
    TrafficLightPosition?: { readonly X: number; readonly Y: number };
    readonly Partition?: string;
    Transparent?: boolean;
    AlwaysOnTop?: boolean;
    AlwaysOnTopLevel?: ElectronAlwaysOnTopLevel;
    SkipTaskbar?: boolean;
    Resizable?: boolean;
    Focusable?: boolean;
    /** On macOS, create a non-activating floating `NSPanel` so clicks fire without stealing OS app focus. */
    NonActivatingPanel?: boolean;
    HasShadow?: boolean;
    Show?: boolean;
    WebPreferences: ElectronWebPreferences;
}

/** Lifecycle events emitted by a managed {@link ElectronBrowserWindow}. */
export type ElectronWindowEventName =
    | 'closed'
    | 'focus'
    | 'blur'
    | 'move'
    | 'resize'
    | 'ready-to-show'
    | 'query-session-end'
    | 'session-end';

/** Managed native BrowserWindow abstraction. */
export interface ElectronBrowserWindow {
    readonly Id: number;
    LoadURL(url: string): Promise<void>;
    Show(): void;
    /** Shows the window without activating or focusing it (optional on older fakes/hosts). */
    ShowInactive?(): void;
    Hide(): void;
    Focus(): void;
    Close(): void;
    Destroy(): void;
    IsDestroyed(): boolean;
    IsVisible(): boolean;
    GetBounds(): DisplayBounds;
    SetBounds(bounds: DisplayBounds): void;
    SetAlwaysOnTop(flag: boolean, level?: ElectronAlwaysOnTopLevel): void;
    SetIgnoreMouseEvents?(ignore: boolean, options?: { Forward?: boolean }): void;
    Send(channel: string, payload: JsonValue): void;
    On(event: ElectronWindowEventName, listener: () => void): () => void;
    /** Intercepts native window `close` events before destruction so resident mode can hide to tray. */
    OnBeforeClose?(listener: (preventDefault: () => void) => void): () => void;
    Restore?(): void;
    IsMinimized?(): boolean;
    /** Updates the Windows taskbar unread overlay badge (no-op on macOS/Linux). */
    SetOverlayBadge?(count: number, description?: string): void;
    Minimize?(): void;
    Maximize?(): void;
    Unmaximize?(): void;
    IsMaximized?(): boolean;
    IsFullScreen?(): boolean;
    Reload?(): void;
    ToggleDevTools?(): void;
    GetURL?(): string;
    SetTitleBarOverlay?(overlay: ElectronTitleBarOverlayOptions): void;
    SetWindowButtonVisibility?(visible: boolean): void;
    SetWindowOpenHandler?(handler: (url: string) => { readonly Action: 'allow' | 'deny' }): void;
    OnWillNavigate?(listener: (targetUrl: string, preventDefault: () => void) => void): () => void;
    OnDidFailLoad?(listener: (details: ElectronDidFailLoadDetails) => void): () => void;
    OnContextMenu?(listener: (params: ElectronContextMenuParams) => void): () => void;
}

/** Factory creating native {@link ElectronBrowserWindow} instances. */
export interface ElectronBrowserWindowFactory {
    CreateWindow(options: ElectronBrowserWindowOptions): ElectronBrowserWindow;
}

/** Incoming request passed to a registered custom protocol handler (`app://`). */
export interface ElectronProtocolRequest {
    readonly Url: string;
    readonly Method: string;
    readonly Headers?: Readonly<Record<string, string>>;
}

/** Response returned by a registered custom protocol handler (`app://`). */
export interface ElectronProtocolResponse {
    readonly StatusCode: number;
    readonly Headers: Readonly<Record<string, string>>;
    readonly Body: Uint8Array;
}

/** Minimal typed `Electron.protocol` host interface. */
export interface ElectronProtocolHost {
    Handle(scheme: string, handler: (request: ElectronProtocolRequest) => Promise<ElectronProtocolResponse>): void;
    IsSchemeRegistered?(scheme: string): boolean;
}

/** Minimal typed `Electron.safeStorage` host interface. */
export interface ElectronSafeStorageHost {
    IsEncryptionAvailable(): boolean;
    EncryptString(plainText: string): Uint8Array;
    DecryptString(encrypted: Uint8Array): string;
}

/** Minimal typed `Electron.globalShortcut` host interface. */
export interface ElectronGlobalShortcutHost {
    Register(accelerator: string, callback: () => void): boolean;
    Unregister(accelerator: string): void;
    UnregisterAll(): void;
    IsRegistered(accelerator: string): boolean;
}

/** Context menu descriptor for native Menu Bar / System Tray items. */
export interface ElectronTrayMenuItem {
    Id: string;
    Label: string;
    Enabled?: boolean;
    Type?: 'normal' | 'separator' | 'checkbox';
    Checked?: boolean;
    OnClick?: () => void;
}

/** Minimal typed `Electron.Tray` host interface. */
export interface ElectronTrayHost {
    SetToolTip(text: string): void;
    SetTitle?(title: string): void;
    /** Updates platform tray icon unread badge indicator (e.g., Windows badged tray icon). */
    SetUnreadBadge?(count: number): void;
    /** Returns `true` when the native OS tray icon was successfully created and is active. */
    IsActive?(): boolean;
    SetContextMenu(items: readonly ElectronTrayMenuItem[]): void;
    GetBounds?(): DisplayBounds;
    OnClick(listener: (bounds?: DisplayBounds) => void): () => void;
    Destroy(): void;
}

/** Native OS application menu item descriptor used by {@link ElectronApplicationMenuHost}. */
export interface ElectronApplicationMenuItem {
    Id?: string;
    Label?: string;
    Role?: string;
    Accelerator?: string;
    Type?: 'normal' | 'separator' | 'submenu' | 'checkbox' | 'radio';
    Enabled?: boolean;
    Submenu?: readonly ElectronApplicationMenuItem[];
    OnClick?: () => void;
}

/** Minimal typed `Electron.Menu.setApplicationMenu` host interface. */
export interface ElectronApplicationMenuHost {
    SetApplicationMenu(template: readonly ElectronApplicationMenuItem[]): void;
    GetApplicationMenuLabels?(): readonly string[];
}

/** Action button shown inside a native OS notification. */
export interface ElectronNotificationAction {
    readonly Type: 'button';
    readonly Text: string;
}

/** Options passed to {@link ElectronNotificationFactory.Create}. */
export interface ElectronNotificationOptions {
    Title: string;
    Body: string;
    Tag?: string;
    Silent?: boolean;
    Urgency?: 'normal' | 'critical' | 'low';
    IconPath?: string;
    Actions?: readonly ElectronNotificationAction[];
}

/** Managed OS notification instance. */
export interface ElectronNotificationInstance {
    Show(): void;
    Close(): void;
    OnClick(listener: () => void): () => void;
    OnAction(listener: (actionIndex: number) => void): () => void;
}

/** Factory creating native OS notifications. */
export interface ElectronNotificationFactory {
    IsSupported(): boolean;
    Create(options: ElectronNotificationOptions): ElectronNotificationInstance;
    IsDoNotDisturbActive?(): boolean;
}

/** Update availability payload returned by `electron-updater`. */
export interface ElectronAutoUpdaterCheckResult {
    UpdateAvailable: boolean;
    Version?: string;
    ReleaseNotesUrl?: string;
}

/** Progress payload emitted during `electron-updater` background downloads. */
export interface ElectronAutoUpdaterProgress {
    Percent: number;
    BytesPerSecond?: number;
    TransferredBytes?: number;
    TotalBytes?: number;
}

/** Event names emitted by {@link ElectronAutoUpdaterHost}. */
export type ElectronAutoUpdaterEventName =
    | 'checking-for-update'
    | 'update-available'
    | 'update-not-available'
    | 'download-progress'
    | 'update-downloaded'
    | 'error';

/** Payload delivered to {@link ElectronAutoUpdaterHost} listeners. */
export interface ElectronAutoUpdaterEventPayload {
    Version?: string;
    ReleaseNotesUrl?: string;
    Progress?: ElectronAutoUpdaterProgress;
    ErrorMessage?: string;
    ErrorCode?: string;
}

/** Typed abstraction over `electron-updater` `autoUpdater`. */
export interface ElectronAutoUpdaterHost {
    CheckForUpdates(): Promise<ElectronAutoUpdaterCheckResult | null>;
    DownloadUpdate(): Promise<void>;
    QuitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
    On(event: ElectronAutoUpdaterEventName, listener: (payload?: ElectronAutoUpdaterEventPayload) => void): () => void;
}

/** Metadata passed alongside incoming `ipcMain.handle` calls identifying the originating window and frame origin. */
export interface ElectronIpcInvokeContext {
    readonly SenderWindowId?: number;
    readonly SenderOrigin?: string;
}

/** Typed `Electron.ipcMain` host interface. */
export interface ElectronIpcMainHost {
    Handle(
        channel: string,
        listener: (
            payload: JsonValue | undefined,
            context?: ElectronIpcInvokeContext
        ) => Promise<JsonValue | void> | JsonValue | void
    ): void;
    RemoveHandler(channel: string): void;
    On(channel: string, listener: (payload: JsonValue | undefined) => void): () => void;
}

/** Typed `Electron.ipcRenderer` interface retained strictly inside preload (never exposed raw). */
export interface ElectronIpcRendererHost {
    Invoke(channel: string, payload?: JsonValue): Promise<JsonValue | void>;
    Send(channel: string, payload?: JsonValue): void;
    On(channel: string, listener: (payload: JsonValue | undefined) => void): () => void;
}

/** Typed `Electron.contextBridge` interface for exposing frozen APIs into isolated renderers. */
export interface ElectronContextBridgeHost {
    ExposeInMainWorld<T extends object>(apiKey: string, api: Readonly<T>): void;
}

/** Typed `Electron.shell` external URL launcher interface. */
export interface ElectronShellExternalHost {
    OpenExternal(url: string): Promise<boolean>;
}

/** OS-level media permission categories inspectable via Electron `systemPreferences`. */
export type DesktopMediaPermissionKind = 'microphone' | 'camera' | 'screen';

/** OS-level media permission access status returned by macOS TCC / OS permission APIs. */
export type DesktopMediaAccessStatus = 'not-determined' | 'granted' | 'denied' | 'restricted' | 'unknown';

/** System Preferences / OS Settings privacy panes opened by helper IPC calls. */
export type DesktopSystemPreferencesPane = 'screen' | 'accessibility' | 'microphone' | 'camera' | 'notifications';

/** Screen or window capture source kind returned by Electron `desktopCapturer`. */
export type DesktopCaptureSourceKind = 'screen' | 'window';

/** Sanitized, serializable capture source descriptor sent to the in-app screen/window picker UI. */
export interface DesktopCaptureSourceDescriptor {
    readonly Id: string;
    readonly Name: string;
    readonly Kind: DesktopCaptureSourceKind;
    readonly DisplayId?: string;
    readonly ThumbnailDataUrl: string;
    readonly AppIconDataUrl?: string;
}

/** Raw capture source returned by {@link ElectronDesktopCapturerHost.GetSources}. */
export interface RawDesktopCaptureSource {
    readonly Id: string;
    readonly Name: string;
    readonly DisplayId?: string;
    readonly ThumbnailDataUrl: string;
    readonly AppIconDataUrl?: string;
    /** Opaque Electron `DesktopCapturerSource` handle forwarded back to `setDisplayMediaRequestHandler` callback. */
    readonly RawSourceHandle: object;
}

/** Options supplied to {@link ElectronDesktopCapturerHost.GetSources}. */
export interface ElectronDesktopCapturerOptions {
    readonly Types: readonly DesktopCaptureSourceKind[];
    readonly ThumbnailSize?: { readonly Width: number; readonly Height: number };
    readonly FetchWindowIcons?: boolean;
}

/** Typed `Electron.desktopCapturer` host interface for screen/window source enumeration. */
export interface ElectronDesktopCapturerHost {
    GetSources(options: ElectronDesktopCapturerOptions): Promise<readonly RawDesktopCaptureSource[]>;
}

/** Typed `Electron.systemPreferences` host interface for macOS TCC media status & prompting. */
export interface ElectronSystemPreferencesHost {
    GetMediaAccessStatus(kind: DesktopMediaPermissionKind): DesktopMediaAccessStatus;
    AskForMediaAccess(kind: 'microphone' | 'camera'): Promise<boolean>;
    IsTrustedAccessibilityClient?(prompt: boolean): boolean;
}

/** Incoming web permission request details forwarded from `session.setPermissionRequestHandler`. */
export interface ElectronSessionPermissionRequest {
    readonly Origin: string;
    readonly Permission: string;
    readonly IsMainFrame?: boolean;
    readonly MediaTypes?: readonly ('video' | 'audio')[];
}

/** Incoming display-media capture request forwarded from `session.setDisplayMediaRequestHandler`. */
export interface ElectronDisplayMediaRequestDetails {
    readonly Origin: string;
    readonly IsMainFrame?: boolean;
    readonly VideoRequested: boolean;
    readonly AudioRequested: boolean;
}

/** Response streams passed back to Electron's `setDisplayMediaRequestHandler` callback. */
export interface ElectronDisplayMediaGrant {
    readonly Video?: object;
    readonly Audio?: 'loopback' | 'loopbackWithMute';
}

/** Typed `Electron.session` permission and display-media request handler host interface. */
export interface ElectronSessionPermissionsHost {
    SetPermissionRequestHandler(
        handler: ((request: ElectronSessionPermissionRequest) => Promise<boolean> | boolean) | null
    ): void;
    SetPermissionCheckHandler(
        handler: ((request: ElectronSessionPermissionRequest) => boolean) | null
    ): void;
    SetDisplayMediaRequestHandler(
        handler:
            | ((
                  request: ElectronDisplayMediaRequestDetails,
                  respond: (grant: ElectronDisplayMediaGrant) => void
              ) => Promise<void> | void)
            | null
    ): void;
    EnsurePartitionHandlers?(partitionId: string): void;
    ClearPartitionStorage?(partitionId: string): Promise<void>;
}

/** Platform-native OS loopback capture backend used by {@link ElectronAudioCaptureHost}. */
export type ElectronAudioCapturePlatformBackend =
    | 'macos-core-audio-tap'
    | 'windows-wasapi-loopback'
    | 'linux-pipewire-monitor';

/** Captured audio channel emitted by dual-track desktop capture. */
export type DesktopAudioCaptureTrack = 'Mic' | 'System' | 'Mixed';

/** Emitted when a 48 kHz `MJOPUS1` shard has been sealed on a desktop capture track. */
export interface DesktopAudioShardEvent {
    readonly SessionId: string;
    readonly Track: DesktopAudioCaptureTrack;
    readonly ShardIndex: number;
    readonly StartSample: number;
    readonly SampleCount: number;
    readonly ShardBytes: Uint8Array;
    readonly RecordedAt: Date;
}

/** Live audio input level sample (`0..1`) for the OS menu bar / tray level meter. */
export interface DesktopAudioLevelEvent {
    readonly Track: DesktopAudioCaptureTrack;
    readonly Level: number;
}

/** Options supplied to {@link ElectronAudioCaptureHost.StartCapture}. */
export interface ElectronAudioCaptureStartOptions {
    readonly SessionId: string;
    readonly CaptureMic: boolean;
    readonly CaptureSystemLoopback: boolean;
    readonly OnShard: (event: DesktopAudioShardEvent) => Promise<void> | void;
    readonly OnLevel?: (event: DesktopAudioLevelEvent) => void;
    readonly OnError?: (error: Error) => void;
}

/**
 * Strongly typed OS-native dual-track audio capture host behind the Electron main process:
 * - macOS: Core Audio Process Tap / ScreenCaptureKit audio
 * - Windows: WASAPI loopback
 * - Linux: PipeWire / PulseAudio monitor
 *
 * Keeps `@memberjunction/desktop-app` 100% headless CI testable with zero native binary coupling.
 */
export interface ElectronAudioCaptureHost {
    readonly Backend: ElectronAudioCapturePlatformBackend;
    CheckPermissions(): Promise<{ MicGranted: boolean; SystemAudioGranted: boolean }>;
    StartCapture(options: ElectronAudioCaptureStartOptions): Promise<void>;
    PauseCapture(): Promise<void>;
    ResumeCapture(): Promise<void>;
    StopCapture(): Promise<void>;
}

/** Persistent key-value store abstraction used in Electron main process (zero browser storage). */
export interface DesktopStateStore {
    ReadItem(key: string): Promise<string | null>;
    WriteItem(key: string, value: string): Promise<void>;
    DeleteItem(key: string): Promise<void>;
}

/** Deterministic in-memory {@link DesktopStateStore} for testing and ephemeral sessions. */
export class InMemoryDesktopStateStore implements DesktopStateStore {
    private readonly entries = new Map<string, string>();

    constructor(initialEntries?: Readonly<Record<string, string>>) {
        if (initialEntries) {
            for (const [key, value] of Object.entries(initialEntries)) {
                this.entries.set(key, value);
            }
        }
    }

    public async ReadItem(key: string): Promise<string | null> {
        return this.entries.get(key) ?? null;
    }

    public async WriteItem(key: string, value: string): Promise<void> {
        this.entries.set(key, value);
    }

    public async DeleteItem(key: string): Promise<void> {
        this.entries.delete(key);
    }

    /** Returns a copy of stored keys for diagnostics and test assertions. */
    public ListKeys(): string[] {
        return Array.from(this.entries.keys());
    }
}

const VALID_STATE_KEY_REGEX = /^[A-Za-z0-9._-]+$/;

/**
 * File-system backed {@link DesktopStateStore} scoped strictly inside an explicit
 * `baseDirectory` (e.g. `app.getPath('userData')`), preventing path traversal.
 */
export class NodeFsDesktopStateStore implements DesktopStateStore {
    private readonly baseDir: string;
    private readonly pathOps: PathContainmentOps;

    constructor(baseDirectory: string, pathOps: PathContainmentOps = path) {
        this.pathOps = pathOps;
        this.baseDir = this.pathOps.resolve(baseDirectory);
    }

    public async ReadItem(key: string): Promise<string | null> {
        const target = this.ResolveSafePath(key);
        try {
            return await readFile(target, 'utf8');
        } catch (err) {
            if (typeof err === 'object' && err !== null && Reflect.get(err, 'code') === 'ENOENT') {
                return null;
            }
            throw err;
        }
    }

    public async WriteItem(key: string, value: string): Promise<void> {
        const target = this.ResolveSafePath(key);
        await mkdir(this.pathOps.dirname(target), { recursive: true });
        await writeFile(target, value, { encoding: 'utf8', mode: 0o600 });
    }

    public async DeleteItem(key: string): Promise<void> {
        const target = this.ResolveSafePath(key);
        await rm(target, { force: true });
    }

    /** Resolves a validated state key inside `baseDirectory` using platform-aware containment. */
    public ResolveSafePath(key: string): string {
        const trimmed = key.trim();
        if (!trimmed || !VALID_STATE_KEY_REGEX.test(trimmed) || trimmed.includes('..')) {
            throw new Error(`Invalid DesktopStateStore key "${key}".`);
        }
        const candidate = this.pathOps.resolve(this.pathOps.join(this.baseDir, `${trimmed}.json`));
        if (!IsPathContainedInDirectory(this.baseDir, candidate, this.pathOps, false)) {
            throw new Error(`DesktopStateStore path escaped base directory for key "${key}".`);
        }
        return candidate;
    }
}

/** Validates that a runtime value is a finite {@link DisplayBounds} object. */
export function IsDisplayBounds(value: RuntimeValue): value is DisplayBounds {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return false;
    }
    const x = Reflect.get(value, 'X');
    const y = Reflect.get(value, 'Y');
    const width = Reflect.get(value, 'Width');
    const height = Reflect.get(value, 'Height');
    return (
        typeof x === 'number' &&
        Number.isFinite(x) &&
        typeof y === 'number' &&
        Number.isFinite(y) &&
        typeof width === 'number' &&
        Number.isFinite(width) &&
        width > 0 &&
        typeof height === 'number' &&
        Number.isFinite(height) &&
        height > 0
    );
}

/** Converts a {@link DisplayBounds} struct into a typed {@link JsonObject}. */
export function SerializeDisplayBounds(bounds: DisplayBounds): JsonObject {
    const result: JsonObject = {
        X: bounds.X,
        Y: bounds.Y,
        Width: bounds.Width,
        Height: bounds.Height,
    };
    if (bounds.ScaleFactor !== undefined) {
        result.ScaleFactor = bounds.ScaleFactor;
    }
    if (bounds.DisplayId !== undefined) {
        result.DisplayId = bounds.DisplayId;
    }
    return result;
}
