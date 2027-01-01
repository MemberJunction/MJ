/**
 * @fileoverview Launchable Electron main-process bootstrap for `@memberjunction/desktop-app`.
 *
 * Dynamically binds Electron's runtime modules (`app`, `BrowserWindow`, `protocol`,
 * `safeStorage`, `ipcMain`, `Tray`, `Notification`, `globalShortcut`, `screen`, `shell`)
 * and optional `electron-updater` behind typed `Electron*Host` interfaces, registers offline
 * `app://mj-libs` and `app://mj-shell` P7 SRI asset protocols, wires
 * {@link RegisterDesktopIpcHandlers}, launches a context-isolated sandboxed BrowserWindow,
 * and supports `--url`, `--preview`, and `--capture-screenshot`.
 */

import { randomUUID } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { JsonObject, JsonValue, RuntimeValue } from '@memberjunction/interactive-component-types';
import {
    ElectronUpdateHostAdapter,
    type DesktopWorkspaceSnapshot,
} from '../adapters/electron-update-host-adapter.js';
import { KeychainAuthAdapter } from '../adapters/keychain-auth-adapter.js';
import {
    NodeFsDesktopStateStore,
    type DesktopMediaAccessStatus,
    type DesktopMediaPermissionKind,
    type DesktopPlatform,
    type DisplayBounds,
    type ElectronAppEventName,
    type ElectronAppEventPayload,
    type ElectronAppHost,
    type ElectronApplicationMenuHost,
    type ElectronApplicationMenuItem,
    type ElectronAppPathName,
    type ElectronAudioCaptureHost,
    type ElectronAudioCapturePlatformBackend,
    type ElectronAutoUpdaterCheckResult,
    type ElectronAutoUpdaterEventName,
    type ElectronAutoUpdaterEventPayload,
    type ElectronAutoUpdaterHost,
    type ElectronBrowserWindow,
    type ElectronBrowserWindowFactory,
    type ElectronBrowserWindowOptions,
    type ElectronContextMenuParams,
    type ElectronDesktopCapturerHost,
    type ElectronDidFailLoadDetails,
    type ElectronDisplay,
    type ElectronDisplayMediaGrant,
    type ElectronDisplayMediaRequestDetails,
    type ElectronGlobalShortcutHost,
    type ElectronIpcInvokeContext,
    type ElectronIpcMainHost,
    type ElectronNotificationFactory,
    type ElectronNotificationInstance,
    type ElectronNotificationOptions,
    type ElectronProtocolHost,
    type ElectronProtocolRequest,
    type ElectronProtocolResponse,
    type ElectronRelaunchOptions,
    type ElectronSafeStorageHost,
    type ElectronScreenHost,
    type ElectronSessionPermissionRequest,
    type ElectronSessionPermissionsHost,
    type ElectronShellExternalHost,
    type ElectronSystemPreferencesHost,
    type ElectronTitleBarOverlayOptions,
    type ElectronTrayHost,
    type ElectronTrayMenuItem,
    type ElectronWindowEventName,
    type RawDesktopCaptureSource,
} from '../contracts/electron-host.js';
import {
    ALLOWED_SHELL_ORIGINS,
    BuildAllowedShellOrigins,
    DesktopSecurityError,
    NormalizeShellOrigin,
    PRELOAD_ALLOW_DEV_AUTH_ARG_PREFIX,
    ParsePreloadAllowedOrigins,
    ShouldAllowDesktopDevAuth,
    ValidateIpcChannel,
} from '../preload/desktop-preload-bridge.js';
import { DesktopAppShell, DesktopShortcutManager, SerializeWorkspaceEntry } from './desktop-app-shell.js';
import { DesktopRealtimeMiniBarController } from './desktop-companion-windows.js';
import {
    BuildExcludedCaptureWindowTitles,
    DesktopMediaPermissionsManager,
} from './desktop-media-permissions.js';
import { BuildNativeContextMenuTemplate } from './desktop-menu.js';
import { DesktopNotetakerController } from './notetaker-capture-controller.js';
import {
    CreateControlConsentLaunchBinding,
    DesktopStandaloneConsentController,
} from './desktop-standalone-consent.js';
import {
    CreateDisplayPickerLaunchBinding,
    DesktopStandaloneScreenPickerController,
    IsBundledDesktopShellTarget,
} from './desktop-standalone-screen-picker.js';
import { GraphQLDesktopControlAuditSink } from '../control/desktop-control-audit-sink.js';
import { DesktopControlHostManager } from '../control/desktop-control-host-manager.js';
import { DesktopHostControlBackend } from '../control/desktop-host-control-backend.js';
import { CreatePlatformDesktopInputBackend } from '../control/native-input-backends.js';
import { RegisterDesktopIpcHandlers, type DesktopIpcRouterHandle } from './ipc-router.js';
import {
    APP_LIBS_HOST,
    APP_PROTOCOL_SCHEME,
    APP_SHELL_HOST,
    CreateUiPrimitivesAssetEntries,
    DESKTOP_ASSET_BASE_URL,
    LocalAssetProtocolHandler,
} from './local-asset-protocol.js';
import {
    DEFAULT_DESKTOP_BRAND_SLUG,
    ResolveDesktopRuntimeBrandBundle,
    SanitizeDesktopUpdateFeedUrl,
    type ResolvedDesktopBrandBundle,
} from './desktop-brand-config.js';
import { FetchDesktopClientVersionPolicy } from './desktop-runtime-policy.js';
import {
    BuildMemberJunctionBowtieTrayIconDataUrl,
    BuildMemberJunctionBowtieTrayIconPng,
    BuildWindowsTaskbarOverlayBadgeDataUrl,
    CompositeUnreadDotOntoBitmap,
} from './badge-png.js';
import {
    DesktopDeepLinkRouter,
    DesktopNotificationManager,
    ExtractMjDeepLinkFromArgv,
} from './notifications-and-deeplinks.js';
import { DesktopTrayController, PinnedDesktopWidgetsManager } from './tray-and-pinned-widgets.js';
import {
    ClassifyWindowOpenUrl,
    ComputeWorkspacePartitionId,
    DiscoverWorkspaceFromUrl,
    IsAllowedWindowNavigation,
    ValidateWorkspaceExplorerUrl,
    WorkspaceRegistry,
    type SavedWorkspaceEntry,
    type WorkspaceValidationPolicy,
} from './workspace-registry.js';

const ELECTRON_MODULE_SPECIFIER = 'electron';
const ELECTRON_UPDATER_SPECIFIER = 'electron-updater';

/** Default `app://` URL loading the bundled native Angular desktop renderer. */
export const DEFAULT_DESKTOP_SHELL_URL = 'app://mj-shell/index.html';

/** Delay before packaged Electron shells trigger their initial non-blocking background update check. */
export const DEFAULT_AUTO_UPDATE_STARTUP_DELAY_MS = 15_000; // 15s post-boot grace period before background auto-update probe

/** Default render settle time before `--capture-screenshot` calls `webContents.capturePage()`. */
export const DEFAULT_SCREENSHOT_SETTLE_MS = 1_500; // Allow bundled Angular renderer to finish initial paint before capturePage()

/** Offline fallback `app://` URL loaded when the configured MJAPI server is unreachable. */
export const DEFAULT_OFFLINE_SHELL_URL = 'app://mj-shell/offline.html';

/** Legacy preview `app://` URL loaded only when `--preview` is explicitly passed. */
export const DEFAULT_PREVIEW_SHELL_URL = 'app://mj-shell/desktop-preview.html';

/** Parsed CLI launch options controlling Electron shell startup and smoke capture. */
export interface DesktopLaunchOptions {
    readonly PreviewMode: boolean;
    readonly TargetUrl: string;
    readonly CaptureScreenshotPath?: string;
    readonly LaunchHidden?: boolean;
}

/** Minimal raw Electron `nativeImage` result returned by `webContents.capturePage()` or `createFromPath()`. */
export interface RawElectronNativeImage {
    // case-violation-ok-legacy-back-compat: mirrors Electron NativeImage API
    toPNG(): Uint8Array;
    // case-violation-ok-legacy-back-compat: mirrors Electron NativeImage API
    toBitmap?(): Uint8Array;
    // case-violation-ok-legacy-back-compat: mirrors Electron NativeImage API
    getSize?(): { readonly width: number; readonly height: number };
    // case-violation-ok-legacy-back-compat: mirrors Electron NativeImage API
    setTemplateImage?(option: boolean): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron NativeImage API
    addRepresentation?(options: {
        readonly scaleFactor: number;
        readonly width?: number;
        readonly height?: number;
        readonly buffer?: Uint8Array;
        readonly dataURL?: string;
    }): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron NativeImage API
    isEmpty?(): boolean;
}

/** Minimal raw Electron `webContents` surface used for IPC sends and screenshots. */
export interface RawElectronWebContents {
    // case-violation-ok-legacy-back-compat: mirrors Electron WebContents API
    send(channel: string, payload?: JsonValue): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron WebContents API
    capturePage(): Promise<RawElectronNativeImage>;
    // case-violation-ok-legacy-back-compat: mirrors Electron WebContents API
    getURL?(): string;
    // case-violation-ok-legacy-back-compat: mirrors Electron WebContents API
    reload?(): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron WebContents API
    toggleDevTools?(): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron WebContents API
    setWindowOpenHandler?(handler: (details: { url: string }) => { action: 'deny' | 'allow' }): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron WebContents API
    on?(event: string, listener: (...args: RuntimeValue[]) => void): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron WebContents API
    removeListener?(event: string, listener: (...args: RuntimeValue[]) => void): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron WebContents API
    inspectElement?(x: number, y: number): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron WebContents API
    replaceMisspelling?(word: string): void;
}

/** Minimal raw Electron `BrowserWindow` instance surface. */
export interface RawElectronBrowserWindow {
    // case-violation-ok-legacy-back-compat: mirrors Electron BrowserWindow API
    readonly id: number;
    // case-violation-ok-legacy-back-compat: mirrors Electron BrowserWindow API
    readonly webContents: RawElectronWebContents;
    // case-violation-ok-legacy-back-compat: mirrors Electron BrowserWindow API
    loadURL(url: string): Promise<void>;
    // case-violation-ok-legacy-back-compat: mirrors Electron BrowserWindow API
    show(): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron BrowserWindow API
    showInactive?(): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron BrowserWindow API
    hide(): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron BrowserWindow API
    focus(): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron BrowserWindow API
    close(): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron BrowserWindow API
    destroy(): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron BrowserWindow API
    isDestroyed(): boolean;
    // case-violation-ok-legacy-back-compat: mirrors Electron BrowserWindow API
    isVisible(): boolean;
    // case-violation-ok-legacy-back-compat: mirrors Electron BrowserWindow API
    getBounds(): { x: number; y: number; width: number; height: number };
    // case-violation-ok-legacy-back-compat: mirrors Electron BrowserWindow API
    setBounds(bounds: { x: number; y: number; width: number; height: number }): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron BrowserWindow API
    setAlwaysOnTop(flag: boolean, level?: string): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron BrowserWindow API
    setVisibleOnAllWorkspaces?(visible: boolean, options?: { visibleOnFullScreen?: boolean }): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron BrowserWindow API
    setIgnoreMouseEvents?(ignore: boolean, options?: { forward?: boolean }): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron BrowserWindow API
    minimize?(): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron BrowserWindow API
    restore?(): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron BrowserWindow API
    isMinimized?(): boolean;
    // case-violation-ok-legacy-back-compat: mirrors Electron BrowserWindow API
    setOverlayIcon?(overlay: RawElectronNativeImage | object | null, description: string): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron BrowserWindow API
    maximize?(): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron BrowserWindow API
    unmaximize?(): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron BrowserWindow API
    isMaximized?(): boolean;
    // case-violation-ok-legacy-back-compat: mirrors Electron BrowserWindow API
    isFullScreen?(): boolean;
    // case-violation-ok-legacy-back-compat: mirrors Electron BrowserWindow API
    setTitleBarOverlay?(overlay: ElectronTitleBarOverlayOptions): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron BrowserWindow API
    setWindowButtonVisibility?(visible: boolean): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron BrowserWindow API
    on(event: string, listener: (...args: RuntimeValue[]) => void): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron BrowserWindow API
    removeListener?(event: string, listener: (...args: RuntimeValue[]) => void): void;
}

/** Minimal raw Electron `BrowserWindow` constructor signature. */
export type RawElectronBrowserWindowConstructor = new (options: object) => RawElectronBrowserWindow;

/** Minimal raw Electron `app` surface. */
export interface RawElectronApp {
    // case-violation-ok-legacy-back-compat: mirrors Electron app API
    getVersion(): string;
    // case-violation-ok-legacy-back-compat: mirrors Electron app API
    getPath(name: ElectronAppPathName): string;
    // case-violation-ok-legacy-back-compat: mirrors Electron app API
    readonly isPackaged: boolean;
    // case-violation-ok-legacy-back-compat: mirrors Electron app API
    getLocale(): string;
    // case-violation-ok-legacy-back-compat: mirrors Electron app API
    setAsDefaultProtocolClient(protocol: string): boolean;
    // case-violation-ok-legacy-back-compat: mirrors Electron app API
    setAppUserModelId?(id: string): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron app API
    getLoginItemSettings?(options?: { args?: readonly string[] }): {
        openAtLogin?: boolean;
        openAsHidden?: boolean;
        wasOpenedAtLogin?: boolean;
        wasOpenedAsHidden?: boolean;
    };
    // case-violation-ok-legacy-back-compat: mirrors Electron app API
    setLoginItemSettings?(settings: { openAtLogin: boolean; openAsHidden?: boolean; args?: readonly string[] }): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron app API
    focus?(options?: { steal?: boolean }): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron app API
    requestSingleInstanceLock?(): boolean;
    // case-violation-ok-legacy-back-compat: mirrors Electron app API
    setBadgeCount?(count: number): boolean;
    // case-violation-ok-legacy-back-compat: mirrors Electron app API
    getBadgeCount?(): number;
    // case-violation-ok-legacy-back-compat: mirrors Electron app API
    quit(): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron app API
    relaunch(options?: { args?: readonly string[]; execPath?: string }): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron app API
    whenReady(): Promise<void>;
    // case-violation-ok-legacy-back-compat: mirrors Electron app API
    on(event: string, listener: (...args: RuntimeValue[]) => void): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron app API
    removeListener?(event: string, listener: (...args: RuntimeValue[]) => void): void;
}

/** Minimal raw Electron display descriptor. */
export interface RawElectronDisplay {
    // case-violation-ok-legacy-back-compat: mirrors Electron Display API
    readonly id: number;
    // case-violation-ok-legacy-back-compat: mirrors Electron Display API
    readonly bounds: { x: number; y: number; width: number; height: number };
    // case-violation-ok-legacy-back-compat: mirrors Electron Display API
    readonly workArea: { x: number; y: number; width: number; height: number };
    // case-violation-ok-legacy-back-compat: mirrors Electron Display API
    readonly scaleFactor: number;
}

/** Minimal raw Electron `screen` surface. */
export interface RawElectronScreen {
    // case-violation-ok-legacy-back-compat: mirrors Electron screen API
    getAllDisplays(): readonly RawElectronDisplay[];
    // case-violation-ok-legacy-back-compat: mirrors Electron screen API
    getPrimaryDisplay(): RawElectronDisplay;
    // case-violation-ok-legacy-back-compat: mirrors Electron screen API
    getDisplayMatching(rect: { x: number; y: number; width: number; height: number }): RawElectronDisplay;
    // case-violation-ok-legacy-back-compat: mirrors Electron screen API
    getCursorScreenPoint?(): { x: number; y: number };
    // case-violation-ok-legacy-back-compat: mirrors Electron screen API
    on?(event: 'display-metrics-changed' | 'display-added' | 'display-removed', listener: (...args: RuntimeValue[]) => void): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron screen API
    removeListener?(
        event: 'display-metrics-changed' | 'display-added' | 'display-removed',
        listener: (...args: RuntimeValue[]) => void
    ): void;
}

/** Minimal raw Electron `protocol` surface. */
export interface RawElectronProtocol {
    // case-violation-ok-legacy-back-compat: mirrors Electron protocol API
    registerSchemesAsPrivileged?(schemes: readonly { scheme: string; privileges: object }[]): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron protocol API
    handle(scheme: string, handler: (request: Request) => Promise<Response>): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron protocol API
    isProtocolHandled?(scheme: string): boolean;
}

/** Minimal raw Electron `safeStorage` surface. */
export interface RawElectronSafeStorage {
    // case-violation-ok-legacy-back-compat: mirrors Electron safeStorage API
    isEncryptionAvailable(): boolean;
    // case-violation-ok-legacy-back-compat: mirrors Electron safeStorage API
    encryptString(plainText: string): Uint8Array;
    // case-violation-ok-legacy-back-compat: mirrors Electron safeStorage API
    decryptString(encrypted: Uint8Array): string;
}

/** Minimal raw Electron `globalShortcut` surface. */
export interface RawElectronGlobalShortcut {
    // case-violation-ok-legacy-back-compat: mirrors Electron globalShortcut API
    register(accelerator: string, callback: () => void): boolean;
    // case-violation-ok-legacy-back-compat: mirrors Electron globalShortcut API
    unregister(accelerator: string): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron globalShortcut API
    unregisterAll(): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron globalShortcut API
    isRegistered(accelerator: string): boolean;
}

/** Minimal raw Electron `Tray` instance surface. */
export interface RawElectronTray {
    // case-violation-ok-legacy-back-compat: mirrors Electron Tray API
    setToolTip(text: string): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron Tray API
    setTitle?(title: string): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron Tray API
    setImage?(image: string | object): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron Tray API
    setContextMenu(menu: object): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron Tray API
    getBounds?(): { x: number; y: number; width: number; height: number };
    // case-violation-ok-legacy-back-compat: mirrors Electron Tray API
    on(event: string, listener: (...args: RuntimeValue[]) => void): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron Tray API
    removeListener?(event: string, listener: (...args: RuntimeValue[]) => void): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron Tray API
    destroy(): void;
}

/** Minimal raw Electron built `Menu` instance surface. */
export interface RawElectronBuiltMenu {
    // case-violation-ok-legacy-back-compat: mirrors Electron Menu API
    popup?(options?: { window?: RawElectronBrowserWindow }): void;
}

/** Minimal raw Electron `Menu` static surface. */
export interface RawElectronMenu {
    // case-violation-ok-legacy-back-compat: mirrors Electron Menu API
    buildFromTemplate(template: readonly object[]): RawElectronBuiltMenu;
    // case-violation-ok-legacy-back-compat: mirrors Electron Menu API
    setApplicationMenu?(menu: object | null): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron Menu API
    getApplicationMenu?(): object | null;
}

/** Minimal raw Electron `nativeImage` static surface. */
export interface RawElectronNativeImageStatic {
    // case-violation-ok-legacy-back-compat: mirrors Electron nativeImage API
    createEmpty(): RawElectronNativeImage | object;
    // case-violation-ok-legacy-back-compat: mirrors Electron nativeImage API
    createFromPath?(filePath: string): RawElectronNativeImage;
    // case-violation-ok-legacy-back-compat: mirrors Electron nativeImage API
    createFromDataURL?(dataUrl: string): RawElectronNativeImage;
    // case-violation-ok-legacy-back-compat: mirrors Electron nativeImage API
    createFromBitmap?(buffer: Uint8Array, options: { width: number; height: number }): RawElectronNativeImage;
}

/** Minimal raw Electron `Notification` instance surface. */
export interface RawElectronNotification {
    // case-violation-ok-legacy-back-compat: mirrors Electron Notification API
    show(): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron Notification API
    close(): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron Notification API
    on(event: string, listener: (...args: RuntimeValue[]) => void): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron Notification API
    removeListener?(event: string, listener: (...args: RuntimeValue[]) => void): void;
}

/** Minimal raw Electron `Notification` constructor + static check. */
export interface RawElectronNotificationConstructor {
    new (options: object): RawElectronNotification;
    // case-violation-ok-legacy-back-compat: mirrors Electron Notification API
    isSupported(): boolean;
}

/** Minimal raw Electron `ipcMain` invoke event surface. */
export interface RawElectronIpcMainEvent {
    // case-violation-ok-legacy-back-compat: mirrors Electron IpcMainInvokeEvent API
    readonly senderFrame?: { readonly origin?: string; readonly url?: string } | null;
    // case-violation-ok-legacy-back-compat: mirrors Electron IpcMainInvokeEvent API
    readonly sender?: { readonly mainFrame?: object | null; getURL?(): string };
}

/** Minimal raw Electron `ipcMain` surface. */
export interface RawElectronIpcMain {
    // case-violation-ok-legacy-back-compat: mirrors Electron ipcMain API
    handle(
        channel: string,
        listener: (event: RawElectronIpcMainEvent, payload?: JsonValue) => Promise<JsonValue | void> | JsonValue | void
    ): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron ipcMain API
    removeHandler(channel: string): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron ipcMain API
    on(channel: string, listener: (event: RawElectronIpcMainEvent, payload?: JsonValue) => void): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron ipcMain API
    removeListener?(channel: string, listener: (event: RawElectronIpcMainEvent, payload?: JsonValue) => void): void;
}

/** Minimal raw Electron `shell` surface. */
export interface RawElectronShell {
    // case-violation-ok-legacy-back-compat: mirrors Electron shell API
    openExternal(url: string): Promise<void>;
}

/** Minimal raw Electron `desktopCapturer` source entry. */
export interface RawElectronDesktopCapturerSource {
    // case-violation-ok-legacy-back-compat: mirrors Electron DesktopCapturerSource API
    readonly id: string;
    // case-violation-ok-legacy-back-compat: mirrors Electron DesktopCapturerSource API
    readonly name: string;
    // case-violation-ok-legacy-back-compat: mirrors Electron DesktopCapturerSource API
    readonly display_id?: string;
    // case-violation-ok-legacy-back-compat: mirrors Electron DesktopCapturerSource API
    readonly thumbnail?: { toDataURL?(): string };
    // case-violation-ok-legacy-back-compat: mirrors Electron DesktopCapturerSource API
    readonly appIcon?: { toDataURL?(): string } | null;
}

/** Minimal raw Electron `desktopCapturer` module surface. */
export interface RawElectronDesktopCapturer {
    // case-violation-ok-legacy-back-compat: mirrors Electron desktopCapturer API
    getSources(options: {
        types: readonly ('screen' | 'window')[];
        thumbnailSize?: { width: number; height: number };
        fetchWindowIcons?: boolean;
    }): Promise<readonly RawElectronDesktopCapturerSource[]>;
}

/** Minimal raw Electron `systemPreferences` module surface. */
export interface RawElectronSystemPreferences {
    // case-violation-ok-legacy-back-compat: mirrors Electron systemPreferences API
    getMediaAccessStatus?(mediaType: DesktopMediaPermissionKind): string;
    // case-violation-ok-legacy-back-compat: mirrors Electron systemPreferences API
    askForMediaAccess?(mediaType: 'microphone' | 'camera'): Promise<boolean>;
    // case-violation-ok-legacy-back-compat: mirrors Electron systemPreferences API
    isTrustedAccessibilityClient?(prompt: boolean): boolean;
}

/** Minimal raw Electron `Session` instance surface. */
export interface RawElectronSessionInstance {
    // case-violation-ok-legacy-back-compat: mirrors Electron Session API
    setPermissionRequestHandler?(
        handler:
            | ((
                  webContents: { getURL?(): string; readonly mainFrame?: object | null } | null,
                  permission: string,
                  callback: (granted: boolean) => void,
                  details?: {
                      securityOrigin?: string;
                      requestingUrl?: string;
                      isMainFrame?: boolean;
                      mediaTypes?: readonly ('video' | 'audio')[];
                  }
              ) => void)
            | null
    ): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron Session API
    setPermissionCheckHandler?(
        handler:
            | ((
                  webContents: { getURL?(): string; readonly mainFrame?: object | null } | null,
                  permission: string,
                  requestingOrigin: string,
                  details?: {
                      securityOrigin?: string;
                      requestingUrl?: string;
                      isMainFrame?: boolean;
                  }
              ) => boolean)
            | null
    ): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron Session API
    setDisplayMediaRequestHandler?(
        handler:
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
            | null
    ): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron Session API
    clearStorageData?(): Promise<void>;
}

/** Minimal raw Electron `session` module surface. */
export interface RawElectronSessionModule {
    // case-violation-ok-legacy-back-compat: mirrors Electron session API
    readonly defaultSession?: RawElectronSessionInstance;
    // case-violation-ok-legacy-back-compat: mirrors Electron session API
    fromPartition?(partition: string): RawElectronSessionInstance;
}

/** Complete typed surface of the dynamically loaded `electron` module. */
export interface RawElectronMainModule {
    readonly App: RawElectronApp;
    readonly BrowserWindow: RawElectronBrowserWindowConstructor;
    readonly Screen: RawElectronScreen;
    readonly Protocol: RawElectronProtocol;
    readonly SafeStorage: RawElectronSafeStorage;
    readonly GlobalShortcut: RawElectronGlobalShortcut;
    readonly Tray?: new (icon: string | object) => RawElectronTray;
    readonly Menu?: RawElectronMenu;
    readonly NativeImage?: RawElectronNativeImageStatic;
    readonly Notification: RawElectronNotificationConstructor;
    readonly IpcMain: RawElectronIpcMain;
    readonly Shell: RawElectronShell;
    readonly DesktopCapturer?: RawElectronDesktopCapturer;
    readonly SystemPreferences?: RawElectronSystemPreferences;
    readonly Session?: RawElectronSessionModule;
}

/** Minimal raw `electron-updater` `autoUpdater` surface. */
export interface RawElectronAutoUpdater {
    // case-violation-ok-legacy-back-compat: mirrors electron-updater API
    autoDownload?: boolean;
    // case-violation-ok-legacy-back-compat: mirrors electron-updater API
    autoInstallOnAppQuit?: boolean;
    // case-violation-ok-legacy-back-compat: mirrors electron-updater API
    channel?: string | null;
    // case-violation-ok-legacy-back-compat: mirrors electron-updater API
    allowDowngrade?: boolean;
    // case-violation-ok-legacy-back-compat: mirrors electron-updater API
    setFeedURL?(options: { provider: 'generic'; url: string; channel?: string } | string): void;
    // case-violation-ok-legacy-back-compat: mirrors electron-updater API
    checkForUpdates(): Promise<{
        isUpdateAvailable?: boolean;
        updateInfo?: { version?: string; releaseNotesUrl?: string };
    } | null>;
    // case-violation-ok-legacy-back-compat: mirrors electron-updater API
    downloadUpdate(): Promise<readonly string[] | void>;
    // case-violation-ok-legacy-back-compat: mirrors electron-updater API
    quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
    // case-violation-ok-legacy-back-compat: mirrors electron-updater API
    on(event: string, listener: (payload?: object) => void): void;
    // case-violation-ok-legacy-back-compat: mirrors electron-updater API
    removeListener?(event: string, listener: (payload?: object) => void): void;
}

/** Complete set of typed Electron host adapters constructed by {@link BuildElectronHostAdapters}. */
export interface ElectronHostAdapterBundle {
    readonly AppHost: ElectronAppHost;
    readonly WindowFactory: ElectronBrowserWindowFactory;
    readonly ScreenHost: ElectronScreenHost;
    readonly ProtocolHost: ElectronProtocolHost;
    readonly SafeStorageHost: ElectronSafeStorageHost;
    readonly GlobalShortcutHost: ElectronGlobalShortcutHost;
    readonly TrayHost: ElectronTrayHost;
    readonly MenuHost: ElectronApplicationMenuHost;
    readonly NotificationFactory: ElectronNotificationFactory;
    readonly IpcMainHost: ElectronIpcMainHost;
    readonly ShellExternalHost: ElectronShellExternalHost;
    readonly AutoUpdaterHost: ElectronAutoUpdaterHost;
    readonly DesktopCapturerHost: ElectronDesktopCapturerHost;
    readonly SystemPreferencesHost: ElectronSystemPreferencesHost;
    readonly SessionPermissionsHost: ElectronSessionPermissionsHost;
    CaptureWindowScreenshot(window: ElectronBrowserWindow): Promise<Uint8Array>;
}

/** Options configuring {@link StartDesktopElectronApp}. */
export interface DesktopElectronBootstrapOptions {
    readonly Argv?: readonly string[];
    readonly ElectronModule?: RawElectronMainModule;
    readonly AutoUpdaterModule?: RawElectronAutoUpdater;
    readonly UpdateFeedUrl?: string;
    readonly UpdateChannel?: string;
    readonly AutoCheckUpdatesDelayMs?: number;
    readonly PreloadScriptPath?: string;
    readonly RendererDistDir?: string;
    readonly BrandConfigPath?: string;
    readonly PreviewHtmlPath?: string;
    readonly PreviewScriptPath?: string;
    readonly OfflineHtmlPath?: string;
    readonly OfflineScriptPath?: string;
    readonly ScreenPickerHtmlPath?: string;
    readonly ScreenPickerScriptPath?: string;
    readonly ScreenPickerPreloadScriptPath?: string;
    readonly UiPrimitivesStylesDir?: string;
    readonly UserDataDir?: string;
}

/** Running desktop shell bootstrap handle returned by {@link StartDesktopElectronApp}. */
export interface DesktopElectronBootstrapResult {
    readonly LaunchOptions: DesktopLaunchOptions;
    readonly Adapters: ElectronHostAdapterBundle;
    readonly AssetProtocol: LocalAssetProtocolHandler;
    readonly AppShell: DesktopAppShell;
    readonly IpcRouter: DesktopIpcRouterHandle;
    readonly ControlManager: DesktopControlHostManager;
    readonly ControlBackend: DesktopHostControlBackend;
    readonly NotetakerController?: DesktopNotetakerController;
    readonly WorkspaceRegistry?: WorkspaceRegistry;
    readonly ScreenshotWrittenPath?: string;
    readonly SecondaryInstanceExited?: boolean;
    Dispose(): void;
}

/**
 * Parses CLI launch flags (`--url`, `--preview`, `--capture-screenshot`) and enforces
 * strict URL protocol validation for external `--url` targets.
 */
export function ParseDesktopLaunchArgs(argv: readonly string[]): DesktopLaunchOptions {
    let rawUrl: string | undefined;
    let previewFlag = false;
    let launchHidden = false;
    let screenshotPath: string | undefined;

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--preview') {
            previewFlag = true;
        } else if (arg === '--launch-hidden') {
            launchHidden = true;
        } else if (arg.startsWith('--url=')) {
            rawUrl = arg.slice('--url='.length);
        } else if (arg === '--url' && i + 1 < argv.length) {
            rawUrl = argv[++i];
        } else if (arg.startsWith('--capture-screenshot=')) {
            screenshotPath = arg.slice('--capture-screenshot='.length);
        } else if (arg === '--capture-screenshot' && i + 1 < argv.length) {
            screenshotPath = argv[++i];
        }
    }

    const previewMode = previewFlag;
    let targetUrl: string;
    if (previewMode) {
        targetUrl = DEFAULT_PREVIEW_SHELL_URL;
    } else if (rawUrl && rawUrl.trim().length > 0) {
        targetUrl = validateAllowedShellTargetUrl(rawUrl);
    } else {
        targetUrl = DEFAULT_DESKTOP_SHELL_URL;
    }

    const normalizedScreenshot = screenshotPath?.trim();
    if (screenshotPath !== undefined && (!normalizedScreenshot || normalizedScreenshot.length === 0)) {
        throw new DesktopSecurityError('Invalid --capture-screenshot path; expected a non-empty file path.');
    }

    return {
        PreviewMode: previewMode,
        TargetUrl: targetUrl,
        ...(launchHidden ? { LaunchHidden: true } : {}),
        ...(normalizedScreenshot ? { CaptureScreenshotPath: resolve(normalizedScreenshot) } : {}),
    };
}

/** Constructs all typed `Electron*Host` adapters from a {@link RawElectronMainModule}. */
export function BuildElectronHostAdapters(
    electronMod: RawElectronMainModule,
    options: {
        readonly AllowedIpcOrigins?: ReadonlySet<string> | (() => ReadonlySet<string>);
        readonly AutoUpdaterModule?: RawElectronAutoUpdater;
        readonly UpdateFeedUrl?: string;
        readonly UpdateChannel?: string;
    } = {}
): ElectronHostAdapterBundle {
    const windowMap = new WeakMap<ElectronBrowserWindow, RawElectronBrowserWindow>();
    const webContentsWindowIds = new WeakMap<object, number>();
    const webContentsBoundOrigins = new WeakMap<object, string>();
    const allowedOrigins = options.AllowedIpcOrigins ?? ALLOWED_SHELL_ORIGINS;
    const shellExternalHost = CreateElectronShellExternalHost(electronMod.Shell);
    const sessionPermissionsHost = CreateElectronSessionPermissionsHost(electronMod.Session, electronMod.App);

    return {
        AppHost: CreateElectronAppHost(electronMod.App),
        WindowFactory: CreateElectronBrowserWindowFactory(
            electronMod.BrowserWindow,
            windowMap,
            allowedOrigins,
            webContentsWindowIds,
            {
                WebContentsBoundOrigins: webContentsBoundOrigins,
                OpenExternalUrl: (url) => shellExternalHost.OpenExternal(url),
                MenuStatic: electronMod.Menu,
                NativeImageStatic: electronMod.NativeImage,
                IsPackaged: () => electronMod.App.isPackaged,
                AllowDevAuth: () => ShouldAllowDesktopDevAuth(electronMod.App.isPackaged, process.env),
                EnsurePartitionHandlers: (partitionId) => sessionPermissionsHost.EnsurePartitionHandlers?.(partitionId),
            }
        ),
        ScreenHost: CreateElectronScreenHost(electronMod.Screen),
        ProtocolHost: CreateElectronProtocolHost(electronMod.Protocol),
        SafeStorageHost: CreateElectronSafeStorageHost(electronMod.SafeStorage),
        GlobalShortcutHost: CreateElectronGlobalShortcutHost(electronMod.GlobalShortcut),
        TrayHost: CreateElectronTrayHost(electronMod.Tray, electronMod.Menu, electronMod.NativeImage),
        MenuHost: CreateElectronApplicationMenuHost(electronMod.Menu),
        NotificationFactory: CreateElectronNotificationFactory(electronMod.Notification),
        IpcMainHost: CreateElectronIpcMainHost(
            electronMod.IpcMain,
            allowedOrigins,
            (sender) => resolveSenderWindowId(sender, webContentsWindowIds, electronMod.BrowserWindow),
            (sender) => (sender ? webContentsBoundOrigins.get(sender) : undefined)
        ),
        ShellExternalHost: shellExternalHost,
        AutoUpdaterHost: CreateElectronAutoUpdaterHost(options.AutoUpdaterModule, {
            FeedUrl: options.UpdateFeedUrl,
            Channel: options.UpdateChannel,
        }),
        DesktopCapturerHost: CreateElectronDesktopCapturerHost(electronMod.DesktopCapturer),
        SystemPreferencesHost: CreateElectronSystemPreferencesHost(electronMod.SystemPreferences),
        SessionPermissionsHost: sessionPermissionsHost,
        CaptureWindowScreenshot: async (win: ElectronBrowserWindow): Promise<Uint8Array> => {
            const rawWin = windowMap.get(win);
            if (!rawWin) {
                throw new Error('Cannot capture screenshot: unknown ElectronBrowserWindow handle.');
            }
            const img = await rawWin.webContents.capturePage();
            return img.toPNG();
        },
    };
}

/** Wraps Electron's `app` singleton behind {@link ElectronAppHost}. */
export function CreateElectronAppHost(rawApp: RawElectronApp): ElectronAppHost {
    return {
        GetVersion: () => rawApp.getVersion(),
        GetPlatform: () => resolveNodePlatform(),
        GetPath: (name) => rawApp.getPath(name),
        IsPackaged: () => rawApp.isPackaged,
        GetLocale: () => rawApp.getLocale(),
        SetAsDefaultProtocolClient: (scheme) => rawApp.setAsDefaultProtocolClient(scheme),
        SetAppUserModelId: rawApp.setAppUserModelId
            ? (appId: string) => rawApp.setAppUserModelId!(appId)
            : undefined,
        GetLoginItemSettings: rawApp.getLoginItemSettings
            ? (options) => {
                  const raw = rawApp.getLoginItemSettings!(
                      options?.Args ? { args: options.Args } : undefined
                  );
                  return {
                      OpenAtLogin: raw?.openAtLogin === true,
                      ...(raw?.openAsHidden !== undefined ? { OpenAsHidden: raw.openAsHidden } : {}),
                      ...(raw?.wasOpenedAtLogin !== undefined ? { WasOpenedAtLogin: raw.wasOpenedAtLogin } : {}),
                      ...(raw?.wasOpenedAsHidden !== undefined ? { WasOpenedAsHidden: raw.wasOpenedAsHidden } : {}),
                  };
              }
            : undefined,
        SetLoginItemSettings: rawApp.setLoginItemSettings
            ? (settings) =>
                  rawApp.setLoginItemSettings!({
                      openAtLogin: settings.OpenAtLogin,
                      ...(settings.OpenAsHidden !== undefined ? { openAsHidden: settings.OpenAsHidden } : {}),
                      ...(settings.Args ? { args: settings.Args } : {}),
                  })
            : undefined,
        Focus: rawApp.focus
            ? (opts) => rawApp.focus!(opts?.Steal !== undefined ? { steal: opts.Steal } : undefined)
            : undefined,
        RequestSingleInstanceLock: rawApp.requestSingleInstanceLock
            ? () => rawApp.requestSingleInstanceLock!()
            : undefined,
        SetBadgeCount: rawApp.setBadgeCount ? (count) => rawApp.setBadgeCount!(count) : undefined,
        GetBadgeCount: rawApp.getBadgeCount ? () => rawApp.getBadgeCount!() : undefined,
        Quit: () => rawApp.quit(),
        Relaunch: (opts?: ElectronRelaunchOptions) =>
            rawApp.relaunch(opts ? { args: opts.Args, execPath: opts.ExecPath } : undefined),
        WhenReady: () => rawApp.whenReady(),
        On: (event: ElectronAppEventName, listener: (payload?: ElectronAppEventPayload) => void) => {
            const wrapped = (...args: RuntimeValue[]): void => {
                listener(extractAppEventPayload(event, args));
            };
            rawApp.on(event, wrapped);
            return () => rawApp.removeListener?.(event, wrapped);
        },
    };
}

/** Optional security and context-menu hooks for {@link CreateElectronBrowserWindowFactory}. */
export interface ElectronBrowserWindowFactoryExtras {
    readonly WebContentsBoundOrigins?: WeakMap<object, string>;
    readonly OpenExternalUrl?: (url: string) => Promise<boolean> | void;
    readonly MenuStatic?: RawElectronMenu;
    readonly NativeImageStatic?: RawElectronNativeImageStatic;
    readonly IsPackaged?: () => boolean;
    readonly AllowDevAuth?: () => boolean;
    readonly EnsurePartitionHandlers?: (partitionId: string) => void;
}

/** Wraps Electron's `BrowserWindow` constructor behind {@link ElectronBrowserWindowFactory}. */
export function CreateElectronBrowserWindowFactory(
    BrowserWindowCtor: RawElectronBrowserWindowConstructor,
    windowMap: WeakMap<ElectronBrowserWindow, RawElectronBrowserWindow> = new WeakMap(),
    _allowedOrigins: ReadonlySet<string> | (() => ReadonlySet<string>) = ALLOWED_SHELL_ORIGINS,
    webContentsWindowIds: WeakMap<object, number> = new WeakMap(),
    extras: ElectronBrowserWindowFactoryExtras = {}
): ElectronBrowserWindowFactory {
    return {
        CreateWindow: (options: ElectronBrowserWindowOptions): ElectronBrowserWindow => {
            const partition = options.Partition ?? options.WebPreferences.Partition;
            if (partition) {
                extras.EnsurePartitionHandlers?.(partition);
            }
            const windowBoundOrigin = resolveWindowBoundOrigin(options);
            const allowDevAuth =
                windowBoundOrigin === 'app://mj-shell' ? extras.AllowDevAuth?.() : undefined;
            const rawWin = new BrowserWindowCtor(mapBrowserWindowOptions(options, allowDevAuth));
            if (options.AlwaysOnTop && options.AlwaysOnTopLevel) {
                rawWin.setAlwaysOnTop(true, options.AlwaysOnTopLevel);
                rawWin.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true });
            }
            webContentsWindowIds.set(rawWin.webContents, rawWin.id);
            extras.WebContentsBoundOrigins?.set(rawWin.webContents, windowBoundOrigin);
            hardenWebContentsNavigation(rawWin, windowBoundOrigin, extras);
            const wrapped = wrapRawBrowserWindow(rawWin, extras.NativeImageStatic);
            windowMap.set(wrapped, rawWin);
            return wrapped;
        },
    };
}

/** Wraps Electron's `screen` module behind {@link ElectronScreenHost}. */
export function CreateElectronScreenHost(rawScreen: RawElectronScreen): ElectronScreenHost {
    return {
        GetAllDisplays: () => rawScreen.getAllDisplays().map(mapRawDisplay),
        GetPrimaryDisplay: () => mapRawDisplay(rawScreen.getPrimaryDisplay()),
        GetDisplayMatching: (bounds: DisplayBounds) =>
            mapRawDisplay(
                rawScreen.getDisplayMatching({
                    x: Math.round(bounds.X),
                    y: Math.round(bounds.Y),
                    width: Math.max(1, Math.round(bounds.Width)),
                    height: Math.max(1, Math.round(bounds.Height)),
                })
            ),
        GetCursorScreenPoint: () => {
            const pt = rawScreen.getCursorScreenPoint?.();
            return pt ? { X: pt.x, Y: pt.y } : undefined;
        },
        OnDisplayMetricsChanged: rawScreen.on
            ? (listener: (display: ElectronDisplay, changedMetrics: readonly string[]) => void): (() => void) => {
                  const wrapped = (_event: RuntimeValue, rawDisplay: RuntimeValue, rawMetrics: RuntimeValue): void => {
                      if (!isRawElectronDisplay(rawDisplay)) {
                          return;
                      }
                      const metrics = Array.isArray(rawMetrics)
                          ? rawMetrics.filter((m): m is string => typeof m === 'string')
                          : [];
                      listener(mapRawDisplay(rawDisplay), metrics);
                  };
                  rawScreen.on!('display-metrics-changed', wrapped);
                  return () => rawScreen.removeListener?.('display-metrics-changed', wrapped);
              }
            : undefined,
    };
}

/** Wraps Electron's `protocol` module behind {@link ElectronProtocolHost}. */
export function CreateElectronProtocolHost(rawProtocol: RawElectronProtocol): ElectronProtocolHost {
    const registered = new Set<string>();
    return {
        Handle: (scheme: string, handler: (request: ElectronProtocolRequest) => Promise<ElectronProtocolResponse>) => {
            registered.add(scheme);
            rawProtocol.handle(scheme, async (webRequest: Request): Promise<Response> => {
                const headers: Record<string, string> = {};
                webRequest.headers.forEach((value, key) => {
                    headers[key] = value;
                });
                const result = await handler({
                    Url: webRequest.url,
                    Method: webRequest.method,
                    Headers: headers,
                });
                return new Response(Buffer.from(result.Body), {
                    status: result.StatusCode,
                    headers: { ...result.Headers },
                });
            });
        },
        IsSchemeRegistered: (scheme: string) =>
            rawProtocol.isProtocolHandled ? rawProtocol.isProtocolHandled(scheme) : registered.has(scheme),
    };
}

/** Wraps Electron's `safeStorage` module behind {@link ElectronSafeStorageHost}. */
export function CreateElectronSafeStorageHost(rawSafeStorage: RawElectronSafeStorage): ElectronSafeStorageHost {
    return {
        IsEncryptionAvailable: () => rawSafeStorage.isEncryptionAvailable(),
        EncryptString: (plainText: string) => Uint8Array.from(rawSafeStorage.encryptString(plainText)),
        DecryptString: (encrypted: Uint8Array) => rawSafeStorage.decryptString(Buffer.from(encrypted)),
    };
}

/** Wraps Electron's `globalShortcut` module behind {@link ElectronGlobalShortcutHost}. */
export function CreateElectronGlobalShortcutHost(
    rawShortcut: RawElectronGlobalShortcut
): ElectronGlobalShortcutHost {
    return {
        Register: (accelerator, callback) => rawShortcut.register(accelerator, callback),
        Unregister: (accelerator) => rawShortcut.unregister(accelerator),
        UnregisterAll: () => rawShortcut.unregisterAll(),
        IsRegistered: (accelerator) => rawShortcut.isRegistered(accelerator),
    };
}

/** Resolves the platform-appropriate tray PNG asset path (`trayTemplate.png` on macOS, `tray-icon.png` on Windows/Linux). */
export function ResolveDefaultTrayIconPath(platform: DesktopPlatform = resolveNodePlatform()): string {
    const fileName = platform === 'darwin' ? 'trayTemplate.png' : 'tray-icon.png';
    return resolve(dirname(fileURLToPath(import.meta.url)), '../../assets/tray', fileName);
}

/** Wraps Electron's `Tray` and `Menu` behind {@link ElectronTrayHost} using real generated PNG tray icons. */
export function CreateElectronTrayHost(
    TrayCtor?: new (icon: string | object) => RawElectronTray,
    MenuStatic?: RawElectronMenu,
    NativeImageStatic?: RawElectronNativeImageStatic,
    trayIconPath?: string
): ElectronTrayHost {
    let rawTray: RawElectronTray | null = null;
    const ensureTray = (): RawElectronTray | null => {
        if (rawTray || !TrayCtor) {
            return rawTray;
        }
        try {
            const icon = createPlatformTrayIcon(NativeImageStatic, trayIconPath);
            rawTray = new TrayCtor(icon);
        } catch {
            rawTray = null;
        }
        return rawTray;
    };

    return {
        SetToolTip: (text: string) => ensureTray()?.setToolTip(text),
        SetTitle: (title: string) => ensureTray()?.setTitle?.(title),
        IsActive: () => rawTray !== null,
        SetUnreadBadge: (count: number) => {
            const tray = ensureTray();
            if (!tray || !tray.setImage) {
                return;
            }
            const platform = resolveNodePlatform();
            if (platform === 'darwin') {
                return;
            }
            const icon =
                count > 0
                    ? createUnreadTrayBadgeIcon(NativeImageStatic, trayIconPath)
                    : createPlatformTrayIcon(NativeImageStatic, trayIconPath);
            tray.setImage(icon);
        },
        SetContextMenu: (items: readonly ElectronTrayMenuItem[]) => {
            const tray = ensureTray();
            if (!tray || !MenuStatic) {
                return;
            }
            const template = items.map((item) => ({
                id: item.Id,
                label: item.Label,
                enabled: item.Enabled ?? true,
                type: item.Type ?? 'normal',
                ...(item.Checked !== undefined ? { checked: item.Checked } : {}),
                click: item.OnClick,
            }));
            tray.setContextMenu(MenuStatic.buildFromTemplate(template));
        },
        GetBounds: () => {
            const rect = ensureTray()?.getBounds?.();
            return rect
                ? { X: rect.x, Y: rect.y, Width: rect.width, Height: rect.height }
                : { X: 0, Y: 0, Width: 0, Height: 0 };
        },
        OnClick: (listener) => {
            const tray = ensureTray();
            if (!tray) {
                return () => undefined;
            }
            const wrapped = (...args: RuntimeValue[]): void => {
                const maybeBounds = args[1];
                listener(extractDisplayBounds(maybeBounds));
            };
            tray.on('click', wrapped);
            return () => tray.removeListener?.('click', wrapped);
        },
        Destroy: () => {
            rawTray?.destroy();
            rawTray = null;
        },
    };
}

/** Wraps Electron's `Menu.setApplicationMenu` behind {@link ElectronApplicationMenuHost}. */
export function CreateElectronApplicationMenuHost(
    MenuStatic?: RawElectronMenu
): ElectronApplicationMenuHost {
    let installedLabels: string[] = [];
    return {
        SetApplicationMenu: (template: readonly ElectronApplicationMenuItem[]) => {
            installedLabels = template
                .map((item) => item.Label)
                .filter((label): label is string => typeof label === 'string' && label.length > 0);
            if (!MenuStatic || !MenuStatic.setApplicationMenu) {
                return;
            }
            const rawTemplate = template.map(mapApplicationMenuItem);
            const builtMenu = MenuStatic.buildFromTemplate(rawTemplate);
            MenuStatic.setApplicationMenu(builtMenu);
        },
        GetApplicationMenuLabels: () => [...installedLabels],
    };
}

function createPlatformTrayIcon(
    NativeImageStatic?: RawElectronNativeImageStatic,
    explicitPath?: string,
    platform: DesktopPlatform = resolveNodePlatform()
): string | object {
    const candidatePath = explicitPath ?? ResolveDefaultTrayIconPath(platform);
    if (NativeImageStatic?.createFromPath && existsSync(candidatePath)) {
        const img = NativeImageStatic.createFromPath(candidatePath);
        if (!img.isEmpty?.()) {
            if (platform === 'darwin') {
                img.setTemplateImage?.(true);
            }
            return img;
        }
    }
    if (NativeImageStatic?.createFromDataURL) {
        const fallbackDataUrl = BuildMemberJunctionBowtieTrayIconDataUrl(
            platform === 'darwin' ? 16 : 32,
            platform === 'darwin' ? 'template' : 'color'
        );
        const fallbackImg = NativeImageStatic.createFromDataURL(fallbackDataUrl);
        if (!fallbackImg.isEmpty?.()) {
            if (platform === 'darwin') {
                // Attach 32x32 @2x Retina representation so the fallback icon stays razor-sharp on HiDPI displays.
                fallbackImg.addRepresentation?.({
                    scaleFactor: 2.0,
                    width: 16,
                    height: 16,
                    buffer: BuildMemberJunctionBowtieTrayIconPng(32, 'template'),
                });
                fallbackImg.setTemplateImage?.(true);
            }
            return fallbackImg;
        }
    }
    return NativeImageStatic ? NativeImageStatic.createEmpty() : '';
}

function createUnreadTrayBadgeIcon(
    NativeImageStatic?: RawElectronNativeImageStatic,
    explicitPath?: string
): string | object {
    const candidateUnreadPath = explicitPath
        ? explicitPath.replace(/\.png$/i, '-unread.png')
        : resolve(dirname(fileURLToPath(import.meta.url)), '../../assets/tray/tray-icon-unread.png');
    if (NativeImageStatic?.createFromPath && existsSync(candidateUnreadPath)) {
        const img = NativeImageStatic.createFromPath(candidateUnreadPath);
        if (!img.isEmpty?.()) {
            return img;
        }
    }
    // Composite a crimson unread dot onto the active brand's own tray bitmap so white-label
    // builds preserve their custom icon and never leak MemberJunction colors (Opus P1-2).
    const baseIcon = createPlatformTrayIcon(NativeImageStatic, explicitPath);
    if (
        NativeImageStatic?.createFromBitmap &&
        typeof baseIcon === 'object' &&
        baseIcon !== null &&
        typeof (baseIcon as RawElectronNativeImage).toBitmap === 'function' &&
        typeof (baseIcon as RawElectronNativeImage).getSize === 'function'
    ) {
        const rawBase = baseIcon as RawElectronNativeImage;
        const size = rawBase.getSize!();
        const bitmap = rawBase.toBitmap!();
        if (size.width > 0 && size.height > 0 && bitmap.length >= size.width * size.height * 4) {
            const composited = CompositeUnreadDotOntoBitmap(bitmap, size.width, size.height, true);
            const badged = NativeImageStatic.createFromBitmap(composited, {
                width: size.width,
                height: size.height,
            });
            if (!badged.isEmpty?.()) {
                return badged;
            }
        }
    }
    return baseIcon;
}

function createWindowsTaskbarOverlayBadge(
    NativeImageStatic: RawElectronNativeImageStatic | undefined,
    count: number
): RawElectronNativeImage | object | null {
    if (count <= 0 || !NativeImageStatic?.createFromDataURL) {
        return null;
    }
    // Real PNG data URL (Electron nativeImage does not rasterize SVG; Opus P1-2).
    const dataUrl = BuildWindowsTaskbarOverlayBadgeDataUrl(count);
    if (!dataUrl) {
        return null;
    }
    const img = NativeImageStatic.createFromDataURL(dataUrl);
    return img.isEmpty?.() ? null : img;
}

function mapApplicationMenuItem(item: ElectronApplicationMenuItem): object {
    return {
        ...(item.Id ? { id: item.Id } : {}),
        ...(item.Label ? { label: item.Label } : {}),
        ...(item.Role ? { role: item.Role } : {}),
        ...(item.Accelerator ? { accelerator: item.Accelerator } : {}),
        ...(item.Type ? { type: item.Type } : {}),
        ...(item.Enabled !== undefined ? { enabled: item.Enabled } : {}),
        ...(item.OnClick ? { click: item.OnClick } : {}),
        ...(item.Submenu ? { submenu: item.Submenu.map(mapApplicationMenuItem) } : {}),
    };
}

/** Wraps Electron's `Notification` constructor behind {@link ElectronNotificationFactory}. */
export function CreateElectronNotificationFactory(
    NotificationCtor: RawElectronNotificationConstructor
): ElectronNotificationFactory {
    return {
        IsSupported: () => NotificationCtor.isSupported(),
        Create: (options: ElectronNotificationOptions): ElectronNotificationInstance => {
            const platform = resolveNodePlatform();
            const defaultIcon =
                options.IconPath ??
                (platform !== 'darwin' && existsSync(ResolveDefaultTrayIconPath(platform))
                    ? ResolveDefaultTrayIconPath(platform)
                    : undefined);
            const instance = new NotificationCtor({
                title: options.Title,
                body: options.Body,
                tag: options.Tag,
                silent: options.Silent,
                urgency: options.Urgency,
                ...(defaultIcon ? { icon: defaultIcon } : {}),
                actions: options.Actions?.map((a) => ({ type: a.Type, text: a.Text })),
            });
            return {
                Show: () => instance.show(),
                Close: () => instance.close(),
                OnClick: (listener) => {
                    instance.on('click', listener);
                    return () => instance.removeListener?.('click', listener);
                },
                OnAction: (listener) => {
                    const wrapped = (...args: RuntimeValue[]): void => {
                        const idx = args[1];
                        if (typeof idx === 'number') {
                            listener(idx);
                        }
                    };
                    instance.on('action', wrapped);
                    return () => instance.removeListener?.('action', wrapped);
                },
            };
        },
    };
}

/**
 * Wraps Electron's `ipcMain` behind {@link ElectronIpcMainHost}, enforcing channel allowlisting
 * and sender-frame origin verification on every incoming invoke call.
 */
export function CreateElectronIpcMainHost(
    rawIpcMain: RawElectronIpcMain,
    allowedOrigins: ReadonlySet<string> | (() => ReadonlySet<string>) = ALLOWED_SHELL_ORIGINS,
    resolveWindowId?: (sender: object | undefined) => number | undefined,
    resolveBoundOrigin?: (sender: object | undefined) => string | undefined
): ElectronIpcMainHost {
    return {
        Handle: (channel, listener) => {
            const validated = ValidateIpcChannel(channel);
            rawIpcMain.handle(validated, async (event, payload) => {
                const senderOrigin = assertTrustedSenderFrame(
                    event,
                    resolveAllowedOriginsSet(allowedOrigins),
                    resolveBoundOrigin?.(event.sender)
                );
                const senderWindowId = resolveWindowId?.(event.sender);
                const context: ElectronIpcInvokeContext = {
                    ...(senderWindowId !== undefined ? { SenderWindowId: senderWindowId } : {}),
                    SenderOrigin: senderOrigin,
                };
                return listener(payload, context);
            });
        },
        RemoveHandler: (channel) => {
            rawIpcMain.removeHandler(ValidateIpcChannel(channel));
        },
        On: (channel, listener) => {
            const validated = ValidateIpcChannel(channel);
            const wrapped = (event: RawElectronIpcMainEvent, payload?: JsonValue): void => {
                assertTrustedSenderFrame(
                    event,
                    resolveAllowedOriginsSet(allowedOrigins),
                    resolveBoundOrigin?.(event.sender)
                );
                listener(payload);
            };
            rawIpcMain.on(validated, wrapped);
            return () => rawIpcMain.removeListener?.(validated, wrapped);
        },
    };
}

/** Wraps Electron's `shell.openExternal` behind {@link ElectronShellExternalHost}. */
export function CreateElectronShellExternalHost(rawShell: RawElectronShell): ElectronShellExternalHost {
    return {
        OpenExternal: async (url: string): Promise<boolean> => {
            await rawShell.openExternal(url);
            return true;
        },
    };
}

/** Wraps Electron's `desktopCapturer` behind {@link ElectronDesktopCapturerHost}. */
export function CreateElectronDesktopCapturerHost(
    rawCapturer?: RawElectronDesktopCapturer
): ElectronDesktopCapturerHost {
    return {
        GetSources: async (options): Promise<readonly RawDesktopCaptureSource[]> => {
            if (!rawCapturer) {
                return [];
            }
            const sources = await rawCapturer.getSources({
                types: options.Types,
                ...(options.ThumbnailSize
                    ? { thumbnailSize: { width: options.ThumbnailSize.Width, height: options.ThumbnailSize.Height } }
                    : {}),
                fetchWindowIcons: options.FetchWindowIcons ?? true,
            });
            return sources.map((src) => ({
                Id: src.id,
                Name: src.name,
                ...(src.display_id ? { DisplayId: src.display_id } : {}),
                ThumbnailDataUrl: src.thumbnail?.toDataURL?.() ?? '',
                ...(src.appIcon?.toDataURL ? { AppIconDataUrl: src.appIcon.toDataURL() } : {}),
                RawSourceHandle: src,
            }));
        },
    };
}

/** Wraps Electron's `systemPreferences` media access APIs behind {@link ElectronSystemPreferencesHost}. */
export function CreateElectronSystemPreferencesHost(
    rawSysPrefs?: RawElectronSystemPreferences,
    platform: DesktopPlatform = resolveNodePlatform()
): ElectronSystemPreferencesHost {
    return {
        GetMediaAccessStatus: (kind: DesktopMediaPermissionKind): DesktopMediaAccessStatus => {
            if (platform !== 'darwin') {
                return 'granted';
            }
            if (!rawSysPrefs?.getMediaAccessStatus) {
                return 'unknown';
            }
            const status = rawSysPrefs.getMediaAccessStatus(kind);
            if (
                status === 'not-determined' ||
                status === 'granted' ||
                status === 'denied' ||
                status === 'restricted' ||
                status === 'unknown'
            ) {
                return status;
            }
            return 'unknown';
        },
        AskForMediaAccess: async (kind: 'microphone' | 'camera'): Promise<boolean> => {
            if (platform !== 'darwin') {
                return true;
            }
            if (!rawSysPrefs?.askForMediaAccess) {
                return false;
            }
            return rawSysPrefs.askForMediaAccess(kind);
        },
        IsTrustedAccessibilityClient: (prompt: boolean): boolean => {
            if (platform !== 'darwin') {
                return true;
            }
            if (!rawSysPrefs?.isTrustedAccessibilityClient) {
                return false;
            }
            return rawSysPrefs.isTrustedAccessibilityClient(prompt) === true;
        },
    };
}

/**
 * Wraps Electron's `session.defaultSession` AND isolated per-workspace partition sessions
 * (`persist:ws-<hash>`) with origin-scoped media permission & display-media handlers.
 */
export function CreateElectronSessionPermissionsHost(
    rawSessionModule?: RawElectronSessionModule,
    rawApp?: RawElectronApp
): ElectronSessionPermissionsHost {
    const trackedSessions = new Set<RawElectronSessionInstance>();
    const wiredSessions = new WeakSet<RawElectronSessionInstance>();
    let permissionRequestHandler:
        | ((request: ElectronSessionPermissionRequest) => Promise<boolean> | boolean)
        | null = null;
    let permissionCheckHandler: ((request: ElectronSessionPermissionRequest) => boolean) | null = null;
    let displayMediaRequestHandler:
        | ((
              request: ElectronDisplayMediaRequestDetails,
              respond: (grant: ElectronDisplayMediaGrant) => void
          ) => Promise<void> | void)
        | null = null;

    const wireSession = (sess: RawElectronSessionInstance | undefined): void => {
        if (!sess) {
            return;
        }
        trackedSessions.add(sess);
        if (wiredSessions.has(sess)) {
            return;
        }
        wiredSessions.add(sess);
        if (permissionRequestHandler) {
            attachPermissionRequestHandlerToSession(sess, permissionRequestHandler);
        }
        if (permissionCheckHandler) {
            attachPermissionCheckHandlerToSession(sess, permissionCheckHandler);
        }
        if (displayMediaRequestHandler) {
            attachDisplayMediaRequestHandlerToSession(sess, displayMediaRequestHandler);
        }
    };

    const ensureDefaultSessionTracked = (): void => {
        if (rawSessionModule?.defaultSession) {
            trackedSessions.add(rawSessionModule.defaultSession);
            wiredSessions.add(rawSessionModule.defaultSession);
        }
    };

    rawApp?.on('session-created', (sessionRaw: RuntimeValue) => {
        if (isRawElectronSessionInstance(sessionRaw)) {
            wireSession(sessionRaw);
        }
    });

    return {
        SetPermissionRequestHandler: (handler) => {
            permissionRequestHandler = handler;
            ensureDefaultSessionTracked();
            for (const sess of trackedSessions) {
                attachPermissionRequestHandlerToSession(sess, handler);
            }
        },
        SetPermissionCheckHandler: (handler) => {
            permissionCheckHandler = handler;
            ensureDefaultSessionTracked();
            for (const sess of trackedSessions) {
                attachPermissionCheckHandlerToSession(sess, handler);
            }
        },
        SetDisplayMediaRequestHandler: (handler) => {
            displayMediaRequestHandler = handler;
            ensureDefaultSessionTracked();
            for (const sess of trackedSessions) {
                attachDisplayMediaRequestHandlerToSession(sess, handler);
            }
        },
        EnsurePartitionHandlers: (partitionId: string): void => {
            const trimmed = typeof partitionId === 'string' ? partitionId.trim() : '';
            if (!trimmed || !rawSessionModule?.fromPartition) {
                return;
            }
            wireSession(rawSessionModule.fromPartition(trimmed));
        },
        ClearPartitionStorage: async (partitionId: string): Promise<void> => {
            const trimmed = typeof partitionId === 'string' ? partitionId.trim() : '';
            if (!trimmed || !rawSessionModule?.fromPartition) {
                return;
            }
            const partitionSession = rawSessionModule.fromPartition(trimmed);
            await partitionSession?.clearStorageData?.();
        },
    };
}

function isRawElectronSessionInstance(value: RuntimeValue): value is RawElectronSessionInstance {
    if (typeof value !== 'object' || value === null) {
        return false;
    }
    return (
        typeof Reflect.get(value, 'setPermissionRequestHandler') === 'function' ||
        typeof Reflect.get(value, 'setPermissionCheckHandler') === 'function' ||
        typeof Reflect.get(value, 'setDisplayMediaRequestHandler') === 'function'
    );
}

function attachPermissionRequestHandlerToSession(
    sess: RawElectronSessionInstance,
    handler: ((request: ElectronSessionPermissionRequest) => Promise<boolean> | boolean) | null
): void {
    if (!sess.setPermissionRequestHandler) {
        return;
    }
    if (!handler) {
        sess.setPermissionRequestHandler(null);
        return;
    }
    sess.setPermissionRequestHandler((_webContents, permission, callback, details) => {
        if (!details || details.isMainFrame === false) {
            callback(false);
            return;
        }
        const origin = resolvePermissionRequestOrigin(details);
        if (!origin) {
            callback(false);
            return;
        }
        const req: ElectronSessionPermissionRequest = {
            Origin: origin,
            Permission: permission,
            IsMainFrame: true,
            ...(details.mediaTypes ? { MediaTypes: details.mediaTypes } : {}),
        };
        void Promise.resolve(handler(req))
            .then((granted) => callback(Boolean(granted)))
            .catch(() => callback(false));
    });
}

function attachPermissionCheckHandlerToSession(
    sess: RawElectronSessionInstance,
    handler: ((request: ElectronSessionPermissionRequest) => boolean) | null
): void {
    if (!sess.setPermissionCheckHandler) {
        return;
    }
    if (!handler) {
        sess.setPermissionCheckHandler(null);
        return;
    }
    sess.setPermissionCheckHandler((_webContents, permission, requestingOrigin, details) => {
        if (details?.isMainFrame === false) {
            return false;
        }
        const origin = resolvePermissionCheckOrigin(requestingOrigin, details);
        if (!origin) {
            return false;
        }
        try {
            return Boolean(handler({ Origin: origin, Permission: permission, IsMainFrame: true }));
        } catch {
            return false;
        }
    });
}

function attachDisplayMediaRequestHandlerToSession(
    sess: RawElectronSessionInstance,
    handler:
        | ((
              request: ElectronDisplayMediaRequestDetails,
              respond: (grant: ElectronDisplayMediaGrant) => void
          ) => Promise<void> | void)
        | null
): void {
    if (!sess.setDisplayMediaRequestHandler) {
        return;
    }
    if (!handler) {
        sess.setDisplayMediaRequestHandler(null);
        return;
    }
    sess.setDisplayMediaRequestHandler((rawReq, callback) => {
        const frame = rawReq?.frame;
        if (!frame || frame.parent != null || (frame.top !== undefined && frame.top !== frame)) {
            safeInvokeDisplayMediaDeny(callback);
            return;
        }
        const origin = resolveDisplayMediaFrameOrigin(frame);
        if (!origin) {
            safeInvokeDisplayMediaDeny(callback);
            return;
        }
        const details: ElectronDisplayMediaRequestDetails = {
            Origin: origin,
            IsMainFrame: true,
            VideoRequested: rawReq?.videoRequested !== false,
            AudioRequested: Boolean(rawReq?.audioRequested),
        };
        const respond = (grant: ElectronDisplayMediaGrant): void => {
            if (!grant.Video && !grant.Audio) {
                safeInvokeDisplayMediaDeny(callback);
                return;
            }
            callback({
                ...(grant.Video ? { video: grant.Video } : {}),
                ...(grant.Audio ? { audio: grant.Audio } : {}),
            });
        };
        void Promise.resolve(handler(details, respond)).catch(() => safeInvokeDisplayMediaDeny(callback));
    });
}

function safeInvokeDisplayMediaDeny(
    callback: (streams: { video?: object; audio?: string }) => void
): void {
    try {
        callback({});
    } catch (err) {
        // Electron 35 throws synchronously with TypeError ("Video was requested, but no video stream was provided")
        // when denying getDisplayMedia via callback({}); swallow only that expected TypeError so IPC cancel settles cleanly.
        if (!(err instanceof TypeError)) {
            throw err;
        }
    }
}

function resolvePermissionRequestOrigin(details: {
    securityOrigin?: string;
    requestingUrl?: string;
    isMainFrame?: boolean;
}): string {
    if (details.isMainFrame === false) {
        return '';
    }
    if (typeof details.securityOrigin === 'string') {
        const trimmed = details.securityOrigin.trim();
        return trimmed.toLowerCase() === 'null' ? '' : trimmed;
    }
    if (typeof details.requestingUrl === 'string') {
        const trimmed = details.requestingUrl.trim();
        return trimmed.toLowerCase() === 'null' ? '' : trimmed;
    }
    return '';
}

function resolvePermissionCheckOrigin(
    requestingOrigin: string,
    details?: { securityOrigin?: string; requestingUrl?: string; isMainFrame?: boolean }
): string {
    if (details?.isMainFrame === false) {
        return '';
    }
    if (typeof details?.securityOrigin === 'string') {
        const secOrigin = details.securityOrigin.trim();
        if (!secOrigin || secOrigin.toLowerCase() === 'null') {
            return '';
        }
    }
    const reqOrigin = typeof requestingOrigin === 'string' ? requestingOrigin.trim() : '';
    if (reqOrigin) {
        return reqOrigin.toLowerCase() === 'null' ? '' : reqOrigin;
    }
    if (typeof details?.securityOrigin === 'string') {
        return details.securityOrigin.trim();
    }
    if (typeof details?.requestingUrl === 'string') {
        const reqUrl = details.requestingUrl.trim();
        return reqUrl.toLowerCase() === 'null' ? '' : reqUrl;
    }
    return '';
}

function resolveDisplayMediaFrameOrigin(frame: { origin?: string; url?: string }): string {
    if (typeof frame.origin === 'string') {
        const trimmed = frame.origin.trim();
        return trimmed.toLowerCase() === 'null' ? '' : trimmed;
    }
    if (typeof frame.url === 'string') {
        const trimmed = frame.url.trim();
        return trimmed.toLowerCase() === 'null' ? '' : trimmed;
    }
    return '';
}

/** Options configuring {@link CreateElectronAutoUpdaterHost} feed overrides. */
export interface ElectronAutoUpdaterHostOptions {
    readonly FeedUrl?: string;
    readonly Channel?: string;
}

/** Wraps optional `electron-updater` behind {@link ElectronAutoUpdaterHost} with a safe no-op fallback. */
export function CreateElectronAutoUpdaterHost(
    rawUpdater?: RawElectronAutoUpdater,
    options: ElectronAutoUpdaterHostOptions = {}
): ElectronAutoUpdaterHost {
    if (!rawUpdater) {
        return {
            CheckForUpdates: async (): Promise<ElectronAutoUpdaterCheckResult | null> => ({ UpdateAvailable: false }),
            DownloadUpdate: async (): Promise<void> => undefined,
            QuitAndInstall: (): void => undefined,
            On: (): (() => void) => () => undefined,
        };
    }

    configureRawAutoUpdater(rawUpdater, options);

    return {
        CheckForUpdates: async () => {
            const result = await rawUpdater.checkForUpdates();
            const version = result?.updateInfo?.version;
            const releaseNotesUrl = result?.updateInfo?.releaseNotesUrl;
            const updateAvailable =
                typeof result?.isUpdateAvailable === 'boolean' ? result.isUpdateAvailable : Boolean(version);
            return {
                UpdateAvailable: updateAvailable,
                ...(version ? { Version: version } : {}),
                ...(typeof releaseNotesUrl === 'string' && releaseNotesUrl.trim().length > 0
                    ? { ReleaseNotesUrl: releaseNotesUrl.trim() }
                    : {}),
            };
        },
        DownloadUpdate: async () => {
            await rawUpdater.downloadUpdate();
        },
        QuitAndInstall: (isSilent?: boolean, isForceRunAfter?: boolean) =>
            rawUpdater.quitAndInstall(isSilent, isForceRunAfter),
        On: (event: ElectronAutoUpdaterEventName, listener: (payload?: ElectronAutoUpdaterEventPayload) => void) => {
            const wrapped = (rawPayload?: object): void => {
                listener(mapRawUpdaterPayload(rawPayload));
            };
            rawUpdater.on(event, wrapped);
            return () => rawUpdater.removeListener?.(event, wrapped);
        },
    };
}

function configureRawAutoUpdater(
    rawUpdater: RawElectronAutoUpdater,
    options: ElectronAutoUpdaterHostOptions
): void {
    // Let ElectronUpdateHostAdapter orchestrate DownloadUpdate() deterministically so state transitions never double-download.
    if ('autoDownload' in rawUpdater) {
        rawUpdater.autoDownload = false;
    }
    if ('autoInstallOnAppQuit' in rawUpdater) {
        rawUpdater.autoInstallOnAppQuit = true;
    }
    const feedUrl = options.FeedUrl?.trim();
    const channel = options.Channel?.trim();
    if (feedUrl && feedUrl.length > 0 && typeof rawUpdater.setFeedURL === 'function') {
        rawUpdater.setFeedURL({
            provider: 'generic',
            url: feedUrl,
            ...(channel ? { channel } : {}),
        });
    } else if (channel && channel.length > 0) {
        rawUpdater.channel = channel;
        // electron-updater's `set channel` setter flips `allowDowngrade = true` as a side effect;
        // reset `allowDowngrade = false` immediately to prevent unintended version downgrades.
        rawUpdater.allowDowngrade = false;
    }
}

/**
 * Registers `app://mj-libs` and `app://mj-shell` offline assets (`tokens.css`, `primitives.css`,
 * compiled Angular desktop renderer in `dist/renderer/`, `offline.html`, `offline.js`,
 * `screen-picker.html`, `screen-picker.js`, and legacy `--preview` files) with SHA-384 SRI digests.
 */
export async function CreateDefaultLocalAssetProtocolHandler(options: {
    readonly RendererDistDir?: string;
    readonly PreviewHtmlPath?: string;
    readonly PreviewScriptPath?: string;
    readonly OfflineHtmlPath?: string;
    readonly OfflineScriptPath?: string;
    readonly ScreenPickerHtmlPath?: string;
    readonly ScreenPickerScriptPath?: string;
    readonly UiPrimitivesStylesDir?: string;
    readonly BrandConfigPath?: string;
    readonly AllowDevAuth?: boolean;
} = {}): Promise<LocalAssetProtocolHandler> {
    const handler = new LocalAssetProtocolHandler({ AssetBaseUrl: DESKTOP_ASSET_BASE_URL });
    const uiEntries = await CreateUiPrimitivesAssetEntries(options.UiPrimitivesStylesDir);
    for (const entry of uiEntries) {
        handler.RegisterAsset({ ...entry, Host: APP_LIBS_HOST });
        const mirroredPath = entry.RelativePath === 'ui/tokens.css'
            ? 'UI/primitives-core/styles/tokens.css'
            : 'UI/primitives-core/styles/primitives.css';
        handler.RegisterAsset({ ...entry, RelativePath: mirroredPath, Host: APP_SHELL_HOST });
    }

    const previewPath = options.PreviewHtmlPath ?? resolveDefaultPreviewHtmlPath();
    const previewHtml = await readFile(previewPath, 'utf8');
    await handler.RegisterTextAsset('desktop-preview.html', previewHtml, 'text/html; charset=utf-8', 'sha384', APP_SHELL_HOST);

    const previewScriptPath = options.PreviewScriptPath ?? resolveDefaultPreviewScriptPath();
    const previewScript = await readFile(previewScriptPath, 'utf8');
    await handler.RegisterTextAsset(
        'desktop-preview.js',
        previewScript,
        'application/javascript; charset=utf-8',
        'sha384',
        APP_SHELL_HOST
    );

    const offlineHtmlPath = options.OfflineHtmlPath ?? resolveDefaultOfflineHtmlPath();
    if (existsSync(offlineHtmlPath)) {
        const offlineHtml = await readFile(offlineHtmlPath, 'utf8');
        await handler.RegisterTextAsset('offline.html', offlineHtml, 'text/html; charset=utf-8', 'sha384', APP_SHELL_HOST);
    }
    const offlineScriptPath = options.OfflineScriptPath ?? resolveDefaultOfflineScriptPath();
    if (existsSync(offlineScriptPath)) {
        const offlineScript = await readFile(offlineScriptPath, 'utf8');
        await handler.RegisterTextAsset(
            'offline.js',
            offlineScript,
            'application/javascript; charset=utf-8',
            'sha384',
            APP_SHELL_HOST
        );
    }

    const rendererDistDir = options.RendererDistDir ?? ResolveDefaultRendererDistDir();
    let baseShellIndexHtml = previewHtml;
    if (existsSync(resolve(rendererDistDir, 'index.html'))) {
        await handler.RegisterDirectoryAssets(rendererDistDir, { Host: APP_SHELL_HOST });
        baseShellIndexHtml = await readFile(resolve(rendererDistDir, 'index.html'), 'utf8');
    } else {
        // Fallback only when compiled Angular renderer dist/renderer/ has not been built yet (e.g., unit-only CI).
        await handler.RegisterTextAsset('index.html', previewHtml, 'text/html; charset=utf-8', 'sha384', APP_SHELL_HOST);
    }

    // Register after the renderer directory so a stale dist copy cannot replace the picker page.
    await registerScreenPickerAssets(handler, options.ScreenPickerHtmlPath, options.ScreenPickerScriptPath);

    // Expose strictly sanitized, zero-secret runtime brand fallback & OpenApp L3 manifest over app://mj-shell
    const brandBundle = ResolveDesktopRuntimeBrandBundle({ BrandConfigPath: options.BrandConfigPath });
    const brandDisplayName = brandBundle.RuntimeConfig.displayName || brandBundle.RuntimeConfig.productName;
    await registerCompanionSurfaceHtmlDocuments(handler, baseShellIndexHtml, brandDisplayName);

    const runtimeConfigPayload =
        options.AllowDevAuth !== undefined
            ? { ...brandBundle.RuntimeConfig, allowDevAuth: options.AllowDevAuth }
            : brandBundle.RuntimeConfig;
    await handler.RegisterTextAsset(
        'brand-config.json',
        `${JSON.stringify(runtimeConfigPayload, null, 2)}\n`,
        'application/json; charset=utf-8',
        'sha384',
        APP_SHELL_HOST
    );
    await handler.RegisterTextAsset(
        'open-apps-manifest.json',
        `${JSON.stringify(brandBundle.OpenAppsManifest, null, 2)}\n`,
        'application/json; charset=utf-8',
        'sha384',
        APP_SHELL_HOST
    );

    return handler;
}

interface CompanionSurfaceDocumentDescriptor {
    readonly FileName: string;
    readonly SurfaceName:
        | 'quick-summon'
        | 'tray'
        | 'mini-bar'
        | 'widget'
        | 'control-border'
        | 'control-hud'
        | 'control-consent';
    readonly TitleSuffix: string;
}

export const COMPANION_SURFACE_DOCUMENTS: readonly CompanionSurfaceDocumentDescriptor[] = [
    { FileName: 'quick-summon.html', SurfaceName: 'quick-summon', TitleSuffix: 'Quick Summon' },
    { FileName: 'tray.html', SurfaceName: 'tray', TitleSuffix: 'Companion' },
    { FileName: 'mini-bar.html', SurfaceName: 'mini-bar', TitleSuffix: 'Realtime Mini-Bar' },
    { FileName: 'widget.html', SurfaceName: 'widget', TitleSuffix: 'Desktop Widget' },
    { FileName: 'control-border.html', SurfaceName: 'control-border', TitleSuffix: 'Desktop Control Indicator' },
    { FileName: 'control-hud.html', SurfaceName: 'control-hud', TitleSuffix: 'Desktop Control HUD' },
    { FileName: 'control-consent.html', SurfaceName: 'control-consent', TitleSuffix: 'Desktop Control Request' },
];

function escapeHtmlTitleText(raw: string): string {
    return raw
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

async function registerCompanionSurfaceHtmlDocuments(
    handler: LocalAssetProtocolHandler,
    baseIndexHtml: string,
    brandDisplayName: string
): Promise<void> {
    const cleanBrand = brandDisplayName.trim() || 'Desktop Workspace';
    for (const surface of COMPANION_SURFACE_DOCUMENTS) {
        const title = escapeHtmlTitleText(`${cleanBrand} ${surface.TitleSuffix}`);
        const surfaceHtml = injectDesktopSurfaceMeta(baseIndexHtml, surface.SurfaceName, title);
        await handler.RegisterTextAsset(
            surface.FileName,
            surfaceHtml,
            'text/html; charset=utf-8',
            'sha384',
            APP_SHELL_HOST
        );
    }
}

function injectDesktopSurfaceMeta(baseHtml: string, surfaceName: string, title: string): string {
    const metaTag = `<meta name="mj-desktop-surface" content="${surfaceName}" />`;
    const withSurfaceAttr = /<html\b[^>]*>/i.test(baseHtml)
        ? baseHtml.replace(/<html\b([^>]*)>/i, (_match, attrs: string) =>
              /data-surface=/i.test(attrs) ? `<html${attrs}>` : `<html${attrs} data-surface="overlay">`
          )
        : baseHtml;
    const withTitle = /<title>[\s\S]*?<\/title>/i.test(withSurfaceAttr)
        ? withSurfaceAttr.replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${title}</title>`)
        : withSurfaceAttr;
    if (/<\/head>/i.test(withTitle)) {
        return withTitle.replace(/<\/head>/i, () => `  ${metaTag}\n</head>`);
    }
    return `${metaTag}\n${withTitle}`;
}

/**
 * Handles the mini-bar desktop control button: stops an active lease, otherwise asks the user for consent.
 * A consent request that waits for an answer stays open, and the mini-bar shows control as inactive.
 */
export async function ToggleMiniBarDesktopControl(
    controlManager: Pick<DesktopControlHostManager, 'GetStateSnapshot' | 'EmergencyStop' | 'RequestControlLease'>,
    miniBar: Pick<DesktopRealtimeMiniBarController, 'CurrentState' | 'UpdateState'>,
    defaultRequesterName: string = 'MemberJunction Agent'
): Promise<void> {
    const snap = controlManager.GetStateSnapshot();
    if (snap.ActiveLease) {
        await controlManager.EmergencyStop('user-stop');
        return;
    }
    if (snap.PendingLease) {
        await miniBar.UpdateState({ DesktopControlActive: false });
        return;
    }
    const currentBar = miniBar.CurrentState;
    await controlManager.RequestControlLease({
        RequestId: `minibar-ctrl-${randomUUID()}`,
        SessionId: currentBar.RoomName ?? 'desktop-realtime-session',
        RequesterName: currentBar.AgentName ?? defaultRequesterName,
        RequesterKind: 'agent',
        RequestedLevel: 'ActWithApproval',
        Reason: 'Requested from Realtime Mini-Bar desktop control toggle.',
    });
}

/**
 * Boots the real Electron desktop runtime: registers privileged `app://` scheme, constructs
 * typed host adapters, attaches `LocalAssetProtocolHandler`, wires `RegisterDesktopIpcHandlers`,
 * starts `DesktopAppShell`, and optionally captures a PNG smoke screenshot via `capturePage()`.
 */
export async function StartDesktopElectronApp(
    options: DesktopElectronBootstrapOptions = {}
): Promise<DesktopElectronBootstrapResult> {
    const rawArgv = options.Argv ?? process.argv.slice(1);
    const launchOptions = ParseDesktopLaunchArgs(rawArgv);
    // Load Electron and register privileged `app://` scheme BEFORE any async I/O (such as
    // loading `electron-updater`) so `registerSchemesAsPrivileged` always runs prior to `app.ready`.
    const electronMod = options.ElectronModule ?? loadElectronMainModuleSync();

    electronMod.Protocol.registerSchemesAsPrivileged?.([
        {
            scheme: APP_PROTOCOL_SCHEME,
            privileges: {
                standard: true,
                secure: true,
                supportFetchAPI: true,
                corsEnabled: true,
                stream: true,
            },
        },
    ]);

    const autoUpdaterMod = options.AutoUpdaterModule ?? (await tryLoadOptionalAutoUpdater());

    const brandBundle = ResolveDesktopRuntimeBrandBundle({ BrandConfigPath: options.BrandConfigPath });
    const workspacePolicy: WorkspaceValidationPolicy = {
        AllowServerSwitching: brandBundle.RuntimeConfig.api.allowServerSwitching,
        PinnedExplorerOrigin: brandBundle.RuntimeConfig.api.explorerUrl ?? null,
        AllowedExplorerOrigins: brandBundle.RuntimeConfig.api.allowedExplorerOrigins,
    };
    const activeAllowedOrigins = new Set<string>(BuildAllowedShellOrigins(launchOptions.TargetUrl));
    const syncActiveAllowedOrigins = (workspaceOrigin: string | null): void => {
        activeAllowedOrigins.clear();
        for (const base of ALLOWED_SHELL_ORIGINS) {
            activeAllowedOrigins.add(base);
        }
        if (workspaceOrigin) {
            activeAllowedOrigins.add(NormalizeShellOrigin(workspaceOrigin));
        }
    };
    const updateFeedUrl = SanitizeDesktopUpdateFeedUrl(
        options.UpdateFeedUrl ?? process.env.MJ_DESKTOP_FEED_URL ?? brandBundle.UpdateDefaults.FeedUrl
    );
    const updateChannel =
        options.UpdateChannel ?? process.env.MJ_DESKTOP_UPDATE_CHANNEL ?? brandBundle.UpdateDefaults.Channel;
    // Decide auto-updater enablement from packaging-time stamped brand-config.json (`autoUpdateEnabled` / `desktopProvider`)
    // or an explicit valid runtime feed URL so GitHub Releases white-label builds work without build-time env vars,
    // while brands packaged with `publish: []` keep the updater cleanly off.
    const autoUpdaterEnabled = brandBundle.AutoUpdateEnabled || Boolean(updateFeedUrl);
    const adapters = BuildElectronHostAdapters(electronMod, {
        AllowedIpcOrigins: () => activeAllowedOrigins,
        AutoUpdaterModule: autoUpdaterEnabled ? autoUpdaterMod : undefined,
        UpdateFeedUrl: updateFeedUrl,
        UpdateChannel: updateChannel,
    });

    if (adapters.AppHost.GetPlatform() === 'win32') {
        adapters.AppHost.SetAppUserModelId?.(brandBundle.AppId);
    }

    if (!launchOptions.CaptureScreenshotPath) {
        const gotLock = adapters.AppHost.RequestSingleInstanceLock
            ? adapters.AppHost.RequestSingleInstanceLock()
            : true;
        if (!gotLock) {
            adapters.AppHost.Quit();
            return createSecondaryInstanceExitResult(launchOptions, adapters, options, activeAllowedOrigins, brandBundle);
        }
    }

    const allowDevAuth = ShouldAllowDesktopDevAuth(adapters.AppHost.IsPackaged(), process.env);
    const assetProtocol = await CreateDefaultLocalAssetProtocolHandler({
        RendererDistDir: options.RendererDistDir,
        PreviewHtmlPath: options.PreviewHtmlPath,
        PreviewScriptPath: options.PreviewScriptPath,
        OfflineHtmlPath: options.OfflineHtmlPath,
        OfflineScriptPath: options.OfflineScriptPath,
        ScreenPickerHtmlPath: options.ScreenPickerHtmlPath,
        ScreenPickerScriptPath: options.ScreenPickerScriptPath,
        UiPrimitivesStylesDir: options.UiPrimitivesStylesDir,
        BrandConfigPath: options.BrandConfigPath,
        AllowDevAuth: allowDevAuth,
    });

    const userDataDir = options.UserDataDir ?? adapters.AppHost.GetPath('userData');
    const stateStore = new NodeFsDesktopStateStore(userDataDir);
    const workspaceRegistry = new WorkspaceRegistry({
        StateStore: stateStore,
        Policy: workspacePolicy,
    });
    await workspaceRegistry.Load();
    const initialWorkspace = await resolveInitialWorkspace(
        launchOptions,
        workspaceRegistry,
        brandBundle,
        workspacePolicy
    );
    syncActiveAllowedOrigins(
        initialWorkspace?.ExplorerOrigin ??
            (IsBundledDesktopShellTarget(launchOptions.TargetUrl)
                ? null
                : NormalizeShellOrigin(launchOptions.TargetUrl))
    );

    const preloadPath = options.PreloadScriptPath ?? ResolveDefaultPreloadScriptPath();
    const shell = wireDesktopShell(
        adapters,
        assetProtocol,
        stateStore,
        preloadPath,
        launchOptions.TargetUrl,
        activeAllowedOrigins,
        brandBundle,
        {
            ScreenPickerPreloadScriptPath: options.ScreenPickerPreloadScriptPath,
            WorkspaceRegistry: workspaceRegistry,
            InitialWorkspace: initialWorkspace,
            LaunchHidden: launchOptions.LaunchHidden === true,
            // Decision A3: resident hide-to-tray defaults on for macOS & Windows; off on Linux where
            // stock GNOME may lack a visible StatusNotifier tray (Opus P2-5).
            KeepRunningInBackground:
                !launchOptions.CaptureScreenshotPath && adapters.AppHost.GetPlatform() !== 'linux',
            OnWorkspaceChanged: (ws) => syncActiveAllowedOrigins(ws?.ExplorerOrigin ?? null),
        }
    );

    // Register IPC handlers BEFORE AppShell.Start() creates & loads BrowserWindows so renderer
    // startup IPC calls (e.g., Companion.UpdateSummary, Updates.GetSnapshot) never race registration.
    const ipcRouter = RegisterDesktopIpcHandlers({
        IpcMain: adapters.IpcMainHost,
        AppShell: shell.AppShell,
        AuthAdapter: shell.AuthAdapter,
        UpdateAdapter: shell.UpdateAdapter,
        NotificationManager: shell.NotificationManager,
        DeepLinkRouter: shell.DeepLinkRouter,
        TrayController: shell.TrayController,
        PinnedWidgetsManager: shell.PinnedWidgetsManager,
        MiniBarController: shell.MiniBarController,
        MediaPermissionsManager: shell.MediaPermissionsManager,
        ControlManager: shell.ControlManager,
        NotetakerController: shell.NotetakerController,
        GetConsentWindow: () => shell.GetConsentWindow(),
        GetStandaloneScreenPickerWindowId: () => shell.GetStandaloneScreenPickerWindowId(),
        OnConnectWorkspace: (rawUrl) =>
            connectWorkspaceFromUrl(rawUrl, workspaceRegistry, workspacePolicy, shell.AppShell),
        DesktopControlEnabled: brandBundle.RuntimeConfig.capabilities.desktopControlEnabled === true,
    });
    shell.SetRouterHandle(ipcRouter);
    await shell.NotetakerController.LoadPersistedAnchors();
    await shell.AppShell.Start();
    shell.NotetakerController.RegisterGlobalShortcut();

    // Route any cold-start branded deep link passed via OS argv (Windows / Linux protocol launches).
    const activeProtocolScheme = brandBundle.RuntimeConfig.identity.urlScheme;
    const startupDeepLink = ExtractMjDeepLinkFromArgv(rawArgv, [activeProtocolScheme]);
    if (startupDeepLink) {
        await shell.DeepLinkRouter.HandleIncomingUrl(startupDeepLink);
    }

    let screenshotWrittenPath: string | undefined;
    let updateStartupTimer: ReturnType<typeof setTimeout> | null = null;
    const clearUpdateTimer = (): void => {
        if (updateStartupTimer !== null) {
            clearTimeout(updateStartupTimer);
            updateStartupTimer = null;
        }
    };

    if (launchOptions.CaptureScreenshotPath && shell.AppShell.MainWindow) {
        if (options.ElectronModule === undefined) {
            await new Promise((resolveDelay) => setTimeout(resolveDelay, DEFAULT_SCREENSHOT_SETTLE_MS));
        }
        await mkdir(dirname(launchOptions.CaptureScreenshotPath), { recursive: true });
        const pngBytes = await adapters.CaptureWindowScreenshot(shell.AppShell.MainWindow);
        await writeFile(launchOptions.CaptureScreenshotPath, pngBytes);
        screenshotWrittenPath = launchOptions.CaptureScreenshotPath;
        shell.DisposeDisplayPicker();
        ipcRouter.Dispose();
        shell.ControlManager.Dispose();
        shell.AppShell.Dispose();
        adapters.AppHost.Quit();
    } else {
        if (autoUpdaterEnabled && adapters.AppHost.IsPackaged() && process.env.MJ_DESKTOP_DISABLE_AUTO_UPDATE !== '1') {
            const delayMs = options.AutoCheckUpdatesDelayMs ?? DEFAULT_AUTO_UPDATE_STARTUP_DELAY_MS;
            updateStartupTimer = setTimeout(() => {
                updateStartupTimer = null;
                void shell.UpdateAdapter.CheckForUpdates();
            }, Math.max(0, delayMs));
            if (typeof updateStartupTimer.unref === 'function') {
                updateStartupTimer.unref();
            }
        }
        wireAppLifecycleCleanup(adapters.AppHost, ipcRouter, shell.AppShell, shell.ControlManager, () => {
            clearUpdateTimer();
            shell.DisposeDisplayPicker();
        });
    }

    return {
        LaunchOptions: launchOptions,
        Adapters: adapters,
        AssetProtocol: assetProtocol,
        AppShell: shell.AppShell,
        IpcRouter: ipcRouter,
        ControlManager: shell.ControlManager,
        ControlBackend: shell.ControlBackend,
        NotetakerController: shell.NotetakerController,
        WorkspaceRegistry: workspaceRegistry,
        ...(screenshotWrittenPath ? { ScreenshotWrittenPath: screenshotWrittenPath } : {}),
        Dispose: () => {
            clearUpdateTimer();
            shell.DisposeDisplayPicker();
            ipcRouter.Dispose();
            shell.ControlManager.Dispose();
            shell.AppShell.Dispose();
        },
    };
}

function createSecondaryInstanceExitResult(
    launchOptions: DesktopLaunchOptions,
    adapters: ElectronHostAdapterBundle,
    options: DesktopElectronBootstrapOptions,
    allowedIpcOrigins: ReadonlySet<string>,
    brandBundle: ResolvedDesktopBrandBundle
): DesktopElectronBootstrapResult {
    const assetProtocol = new LocalAssetProtocolHandler({ AssetBaseUrl: DESKTOP_ASSET_BASE_URL });
    const userDataDir = options.UserDataDir ?? adapters.AppHost.GetPath('userData');
    const stateStore = new NodeFsDesktopStateStore(userDataDir);
    const preloadPath = options.PreloadScriptPath ?? ResolveDefaultPreloadScriptPath();
    const shell = wireDesktopShell(
        adapters,
        assetProtocol,
        stateStore,
        preloadPath,
        launchOptions.TargetUrl,
        allowedIpcOrigins,
        brandBundle,
        { ScreenPickerPreloadScriptPath: options.ScreenPickerPreloadScriptPath }
    );
    const noopRouter = createNoopIpcRouterHandle();
    return {
        LaunchOptions: launchOptions,
        Adapters: adapters,
        AssetProtocol: assetProtocol,
        AppShell: shell.AppShell,
        IpcRouter: noopRouter,
        ControlManager: shell.ControlManager,
        ControlBackend: shell.ControlBackend,
        SecondaryInstanceExited: true,
        Dispose: () => {
            shell.DisposeDisplayPicker();
            shell.ControlManager.Dispose();
            shell.AppShell.Dispose();
        },
    };
}

function createNoopIpcRouterHandle(): DesktopIpcRouterHandle {
    const noop = (): void => undefined;
    return {
        RegisteredChannels: Object.freeze([]),
        InvokeChannels: Object.freeze([]),
        EventChannels: Object.freeze([]),
        IsDisposed: () => true,
        InvokeChannel: async () => undefined,
        EmitAuthSessionChanged: noop,
        EmitUpdateSnapshot: noop,
        EmitNotificationAction: noop,
        EmitDeepLinkReceived: noop,
        EmitShellMenuAction: noop,
        EmitNotetakerStateChanged: noop,
        EmitDisplayPickerRequested: noop,
        EmitDisplayPickerDismissed: noop,
        EmitMiniBarStateChanged: noop,
        EmitMiniBarAction: noop,
        EmitCompanionStateChanged: noop,
        EmitControlStateChanged: noop,
        EmitControlConsentRequested: noop,
        EmitControlAuditEntry: noop,
        Dispose: noop,
    };
}

function wireDesktopShell(
    adapters: ElectronHostAdapterBundle,
    assetProtocol: LocalAssetProtocolHandler,
    stateStore: NodeFsDesktopStateStore,
    preloadPath: string,
    targetUrl: string,
    allowedOrigins: ReadonlySet<string>,
    brandBundle: ResolvedDesktopBrandBundle,
    shellOptions: {
        readonly ScreenPickerPreloadScriptPath?: string;
        readonly WorkspaceRegistry?: WorkspaceRegistry;
        readonly InitialWorkspace?: SavedWorkspaceEntry | null;
        readonly LaunchHidden?: boolean;
        readonly KeepRunningInBackground?: boolean;
        readonly OnWorkspaceChanged?: (workspace: SavedWorkspaceEntry | null) => void;
    } = {}
): {
    AppShell: DesktopAppShell;
    AuthAdapter: KeychainAuthAdapter;
    UpdateAdapter: ElectronUpdateHostAdapter;
    NotificationManager: DesktopNotificationManager;
    DeepLinkRouter: DesktopDeepLinkRouter;
    TrayController: DesktopTrayController;
    PinnedWidgetsManager: PinnedDesktopWidgetsManager;
    MiniBarController: DesktopRealtimeMiniBarController;
    MediaPermissionsManager: DesktopMediaPermissionsManager;
    ControlManager: DesktopControlHostManager;
    ControlBackend: DesktopHostControlBackend;
    NotetakerController: DesktopNotetakerController;
    SetRouterHandle: (handle: DesktopIpcRouterHandle) => void;
    GetConsentWindow: () => ElectronBrowserWindow | null;
    GetStandaloneScreenPickerWindowId: () => number | null;
    DisposeDisplayPicker: () => void;
} {
    const protocolScheme = brandBundle.RuntimeConfig.identity.urlScheme;
    const brandDisplayName = brandBundle.RuntimeConfig.displayName || brandBundle.RuntimeConfig.productName;
    const brandDocsUrl = brandBundle.RuntimeConfig.links?.docsUrl ?? brandBundle.RuntimeConfig.links?.supportUrl;
    const desktopControlEnabled = brandBundle.RuntimeConfig.capabilities.desktopControlEnabled === true;
    const initialPartitionScope =
        shellOptions.InitialWorkspace?.PartitionId ??
        (IsBundledDesktopShellTarget(targetUrl) ? null : ComputeWorkspacePartitionId(NormalizeShellOrigin(targetUrl)));
    const authAdapter = new KeychainAuthAdapter({
        SafeStorage: adapters.SafeStorageHost,
        StateStore: stateStore,
        InitialScopeKey: initialPartitionScope,
        ProtocolScheme: protocolScheme,
    });
    let shellRef: DesktopAppShell | null = null;
    let routerRef: DesktopIpcRouterHandle | null = null;
    let notificationManagerRef: DesktopNotificationManager | null = null;
    let lastMiniBarScreenShare = false;

    const platform = adapters.AppHost.GetPlatform();
    const controlInputBackend = CreatePlatformDesktopInputBackend({
        Platform: platform,
        SystemPreferencesHost: adapters.SystemPreferencesHost,
        ScreenHost: adapters.ScreenHost,
    });
    const controlAuditSink = new GraphQLDesktopControlAuditSink({
        AuthAdapter: authAdapter,
    });
    const effectiveTargetUrl = shellOptions.InitialWorkspace?.ExplorerUrl ?? targetUrl;
    const bundledShell = IsBundledDesktopShellTarget(effectiveTargetUrl);
    let controlManagerRef: DesktopControlHostManager | null = null;
    const standaloneConsent = new DesktopStandaloneConsentController({
        WindowFactory: adapters.WindowFactory,
        ScreenHost: adapters.ScreenHost,
        PreloadScriptPath: preloadPath,
        AppName: brandDisplayName,
        DenyPending: (requestId, leaseId) => {
            void controlManagerRef?.RespondToConsentRequest(requestId, false, { ExpectedLeaseId: leaseId });
        },
    });
    const isCurrentlyBundledShell = (): boolean => {
        const activeOrigin = shellRef?.ActiveWorkspaceOrigin;
        if (activeOrigin) {
            return false;
        }
        return bundledShell;
    };
    const controlConsentBinding = {
        HandleRequested: (lease: Parameters<ReturnType<typeof CreateControlConsentLaunchBinding>['HandleRequested']>[0]) => {
            if (isCurrentlyBundledShell()) {
                routerRef?.EmitControlConsentRequested(lease);
                return;
            }
            void standaloneConsent.Present(lease);
        },
        SyncState: (snapshot: Parameters<ReturnType<typeof CreateControlConsentLaunchBinding>['SyncState']>[0]) => {
            // An open standalone window follows its request even when its workspace is gone
            if (!isCurrentlyBundledShell() || standaloneConsent.Window) {
                standaloneConsent.SyncState(snapshot);
            }
        },
        Dispose: () => standaloneConsent.Dispose(),
    };
    const controlManager = new DesktopControlHostManager({
        Platform: platform,
        InputBackend: controlInputBackend,
        WindowFactory: adapters.WindowFactory,
        ScreenHost: adapters.ScreenHost,
        GlobalShortcutHost: adapters.GlobalShortcutHost,
        StateStore: stateStore,
        AuditSink: controlAuditSink,
        DesktopControlEnabled: desktopControlEnabled,
        AppName: brandDisplayName,
        ManagedPolicy: desktopControlEnabled
            ? null
            : {
                  AllowDesktopControl: false,
                  LockedSupportPermissionCeiling: 'Disabled',
              },
        PreloadScriptPath: preloadPath,
        OnStateChanged: (snapshot) => {
            controlConsentBinding.SyncState(snapshot);
            routerRef?.EmitControlStateChanged(snapshot);
            if (miniBarController.CurrentState.Active) {
                void miniBarController.UpdateState({
                    DesktopControlActive: desktopControlEnabled && snapshot.ActiveLease?.Status === 'active',
                });
            }
        },
        OnConsentRequested: (lease) => controlConsentBinding.HandleRequested(lease),
        OnAuditEntry: (entry) => routerRef?.EmitControlAuditEntry(entry),
    });
    controlManagerRef = controlManager;
    const unsubscribeDisplayMetrics = adapters.ScreenHost.OnDisplayMetricsChanged?.((display) => {
        const currentBounds = controlManager.GetStateSnapshot().SharedDisplayBounds;
        if (!currentBounds) {
            return;
        }
        if (currentBounds.DisplayId !== undefined && String(currentBounds.DisplayId) === String(display.Id)) {
            controlManager.SetSharedDisplayBounds(display.Bounds);
        } else {
            controlManager.RefreshSharedDisplayBounds();
        }
    });
    const controlBackend = new DesktopHostControlBackend({
        ControlManager: controlManager,
        ScreenHost: adapters.ScreenHost,
    });

    let mediaPermissionsManager: DesktopMediaPermissionsManager | null = null;
    let standalonePickerWindow: ElectronBrowserWindow | null = null;
    const trackingPickerWindowFactory: ElectronBrowserWindowFactory = {
        CreateWindow: (windowOptions) => {
            const win = adapters.WindowFactory.CreateWindow(windowOptions);
            standalonePickerWindow = win;
            win.On('closed', () => {
                if (standalonePickerWindow === win) {
                    standalonePickerWindow = null;
                }
            });
            return win;
        },
    };
    const standalonePicker = new DesktopStandaloneScreenPickerController({
        WindowFactory: trackingPickerWindowFactory,
        ScreenHost: adapters.ScreenHost,
        PreloadScriptPath:
            shellOptions.ScreenPickerPreloadScriptPath ?? ResolveDefaultScreenPickerPreloadScriptPath(),
        CancelSelection: (requestId, reason) =>
            mediaPermissionsManager?.CancelDisplaySelection(requestId, reason) ?? false,
    });
    const displayPickerBinding = {
        HandleRequested: (request: Parameters<ReturnType<typeof CreateDisplayPickerLaunchBinding>['HandleRequested']>[0]) => {
            if (isCurrentlyBundledShell()) {
                routerRef?.EmitDisplayPickerRequested(request);
                return;
            }
            void standalonePicker.Present(request);
        },
        HandleDismissed: (event: Parameters<ReturnType<typeof CreateDisplayPickerLaunchBinding>['HandleDismissed']>[0]) => {
            if (!isCurrentlyBundledShell()) {
                standalonePicker.Dismiss(event);
            }
            routerRef?.EmitDisplayPickerDismissed(event);
        },
        Dispose: () => standalonePicker.Dispose(),
    };
    mediaPermissionsManager = new DesktopMediaPermissionsManager({
        Platform: platform,
        AllowedOrigins: allowedOrigins,
        SessionPermissionsHost: adapters.SessionPermissionsHost,
        DesktopCapturerHost: adapters.DesktopCapturerHost,
        SystemPreferencesHost: adapters.SystemPreferencesHost,
        ShellExternalHost: adapters.ShellExternalHost,
        ExcludedWindowTitles: BuildExcludedCaptureWindowTitles(brandDisplayName),
        OnDisplayPickerRequested: (request) => displayPickerBinding.HandleRequested(request),
        OnDisplayPickerDismissed: (event) => displayPickerBinding.HandleDismissed(event),
        OnDisplaySourceSelected: (rawSource) => {
            if (!rawSource.Id.startsWith('screen:') || !rawSource.DisplayId) {
                controlManager.SetSharedDisplayBounds(null);
                return;
            }
            const matched = adapters.ScreenHost.GetAllDisplays().find((d) => String(d.Id) === String(rawSource.DisplayId));
            controlManager.SetSharedDisplayBounds(matched?.Bounds ?? null);
        },
    });

    const miniBarController = new DesktopRealtimeMiniBarController({
        WindowFactory: adapters.WindowFactory,
        ScreenHost: adapters.ScreenHost,
        PreloadScriptPath: preloadPath,
        AppName: brandDisplayName,
        DesktopControlEnabled: desktopControlEnabled,
        OnStateChanged: (state) => {
            routerRef?.EmitMiniBarStateChanged(state);
            const nextScreenShare = state.Active && state.ScreenShareEnabled;
            if (nextScreenShare !== lastMiniBarScreenShare) {
                lastMiniBarScreenShare = nextScreenShare;
                void controlManager.SetScreenShareActive(nextScreenShare);
                notificationManagerRef?.SetScreenShareActive(nextScreenShare);
            }
        },
        OnAction: async (action) => {
            if (action === 'toggle-screen-share') {
                await shellRef?.EnsureMainWindow();
            } else if (action === 'toggle-desktop-control') {
                if (!desktopControlEnabled) {
                    return;
                }
                await ToggleMiniBarDesktopControl(controlManager, miniBarController, `${brandDisplayName} Agent`);
            }
            routerRef?.EmitMiniBarAction(action);
        },
        OnExpandMainWindow: async () => {
            await shellRef?.NavigateMain({ Route: 'chat', VoiceSessionActive: true });
        },
    });

    let deepLinkRouterRef: DesktopDeepLinkRouter | null = null;
    let trayControllerRef: DesktopTrayController | null = null;
    const notificationManager = new DesktopNotificationManager({
        NotificationFactory: adapters.NotificationFactory,
        AppHost: adapters.AppHost,
        OnAction: (evt) => {
            void shellRef?.EnsureMainWindow();
            routerRef?.EmitNotificationAction(evt);
            if (evt.DeepLinkUrl) {
                void deepLinkRouterRef?.HandleIncomingUrl(evt.DeepLinkUrl);
            }
        },
        OnBadgeChanged: (count) => {
            trayControllerRef?.SetUnreadCount(count);
            shellRef?.UpdateTaskbarBadge(count);
        },
        OnPauseChanged: () => {
            shellRef?.SyncTrayResidentState();
        },
    });
    notificationManagerRef = notificationManager;
    const shortcutManager = new DesktopShortcutManager({
        GlobalShortcutHost: adapters.GlobalShortcutHost,
        Platform: adapters.AppHost.GetPlatform(),
        OnQuickSummon: async () => {
            await shellRef?.ToggleQuickSummon(true);
        },
    });
    const deepLinkRouter = new DesktopDeepLinkRouter({
        AppHost: adapters.AppHost,
        ShellExternalHost: adapters.ShellExternalHost,
        ProtocolScheme: protocolScheme,
        OnRoute: async (link) => {
            if (link.Kind === 'auth') {
                await handleAuthCallbackDeepLink(authAdapter, link, routerRef, controlManager);
                return;
            }
            if (link.Kind === 'dashboard' && link.TearOff) {
                await shellRef?.HandleDeepLink(link);
                return;
            }
            if (isCurrentlyBundledShell()) {
                routerRef?.EmitDeepLinkReceived(link.RawUrl);
            }
            await shellRef?.HandleDeepLink(link);
        },
    });
    deepLinkRouterRef = deepLinkRouter;
    const trayController = new DesktopTrayController({
        TrayHost: adapters.TrayHost,
        WindowFactory: adapters.WindowFactory,
        ScreenHost: adapters.ScreenHost,
        Platform: platform,
        AppName: brandDisplayName,
        PreloadScriptPath: preloadPath,
        KeepRunningInBackground: shellOptions.KeepRunningInBackground ?? platform !== 'linux',
        OnOpenMainShell: () => void shellRef?.EnsureMainWindow(),
        OnOpenInbox: () => void shellRef?.OpenInbox(),
        OnQuickSummon: () => void shellRef?.ToggleQuickSummon(false),
        OnStartVoiceCall: () => void shellRef?.StartVoiceCall(),
        OnToggleKeepRunningInBackground: (next) => {
            void shellRef?.SetResidentSettings({ KeepRunningInBackground: next });
        },
        OnToggleLaunchAtLogin: (next) => {
            void shellRef?.SetResidentSettings({ LaunchAtLogin: next });
        },
        OnTogglePauseNotifications: (pauseOneHour) => {
            const ONE_HOUR_MS = 60 * 60 * 1000; // 1-hour snooze window matching Tray Popover & Notification Preferences
            void shellRef?.SetResidentSettings({
                PausedUntilIso: pauseOneHour ? new Date(Date.now() + ONE_HOUR_MS).toISOString() : null,
            });
        },
        OnOpenNotificationSettings: () => {
            void mediaPermissionsManager?.OpenSystemPreferences('notifications');
        },
        OnQuitApp: () => shellRef?.QuitApp(),
        OnRecordOpenRequested: (req) => shellRef?.OpenRecord(req),
    });
    trayControllerRef = trayController;
    const pinnedWidgetsManager = new PinnedDesktopWidgetsManager({
        WindowFactory: adapters.WindowFactory,
        ScreenHost: adapters.ScreenHost,
        StateStore: stateStore,
        PreloadScriptPath: preloadPath,
        OnRecordOpenRequested: (req) => shellRef?.OpenRecord(req),
    });
    const notetakerController = new DesktopNotetakerController({
        AudioCaptureHost: createDesktopAudioCaptureHost(platform, adapters.SystemPreferencesHost),
        TrayHost: adapters.TrayHost,
        PinnedWidgetsManager: pinnedWidgetsManager,
        ShortcutHost: adapters.GlobalShortcutHost,
        NotificationManager: notificationManager,
        StateStore: stateStore,
        InitialScopeKey: initialPartitionScope,
        AppName: brandDisplayName,
        ProtocolScheme: protocolScheme,
        OnUploadShard: async () => {
            throw new Error('Notetaker audio shard upload is not available in this build.');
        },
        OnStateChanged: (snapshot) => routerRef?.EmitNotetakerStateChanged(snapshot),
    });
    const updateAdapter = new ElectronUpdateHostAdapter({
        AutoUpdater: adapters.AutoUpdaterHost,
        AppHost: adapters.AppHost,
        StateStore: stateStore,
        ResolvePolicy: async () => {
            const storedSession = await authAdapter.GetSession().catch(() => null);
            const allowSwitching = brandBundle.RuntimeConfig.api.allowServerSwitching !== false;
            const activeCompanionServerUrl = allowSwitching
                ? miniBarController.CompanionSummary.ServerUrl?.trim()
                : undefined;
            const serverUrl = allowSwitching
                ? activeCompanionServerUrl || storedSession?.ServerUrl || brandBundle.RuntimeConfig.api.defaultServerUrl
                : brandBundle.RuntimeConfig.api.defaultServerUrl;
            const policy = await FetchDesktopClientVersionPolicy(serverUrl, {
                Platform: platform,
                AppSlug: brandBundle.RuntimeConfig.slug,
                CurrentVersion: adapters.AppHost.GetVersion(),
            });
            return {
                ...(policy?.minSupportedVersion ? { MinSupportedClientVersion: policy.minSupportedVersion } : {}),
                ...(policy?.releaseNotesUrl || policy?.updateUrl
                    ? { ReleaseNotesUrl: policy.releaseNotesUrl ?? policy.updateUrl ?? undefined }
                    : {}),
            };
        },
        WorkspaceStateProvider: {
            CaptureWorkspaceSnapshot: (): DesktopWorkspaceSnapshot => shellRef!.CaptureWorkspaceSnapshot(),
            RestoreWorkspaceSnapshot: (snap) => shellRef!.RestoreWorkspaceSnapshot(snap),
        },
        OnBeforeQuitForUpdate: () => shellRef?.BeginQuitForUpdate(),
        OnQuitForUpdateFailed: () => shellRef?.CancelQuitForUpdate(),
    });

    const appShell = new DesktopAppShell({
        AppHost: adapters.AppHost,
        WindowFactory: adapters.WindowFactory,
        ScreenHost: adapters.ScreenHost,
        ProtocolHost: adapters.ProtocolHost,
        AssetProtocol: assetProtocol,
        AuthAdapter: authAdapter,
        UpdateAdapter: updateAdapter,
        ShortcutManager: shortcutManager,
        NotificationManager: notificationManager,
        DeepLinkRouter: deepLinkRouter,
        TrayController: trayController,
        PinnedWidgetsManager: pinnedWidgetsManager,
        MiniBarController: miniBarController,
        MediaPermissionsManager: mediaPermissionsManager,
        MenuHost: adapters.MenuHost,
        WorkspaceRegistry: shellOptions.WorkspaceRegistry,
        StateStore: stateStore,
        InitialWorkspace: shellOptions.InitialWorkspace,
        KeepRunningInBackground: shellOptions.KeepRunningInBackground ?? platform !== 'linux',
        LaunchHidden: shellOptions.LaunchHidden === true,
        AppName: brandDisplayName,
        DocsUrl: brandDocsUrl,
        PreloadScriptPath: preloadPath,
        MainShellUrl: targetUrl,
        OnOpenExternalUrl: (url) => deepLinkRouter.OpenExternalSafeUrl(url),
        OnWorkspaceChanged: (ws) => {
            authAdapter.SetActiveScope(ws?.PartitionId ?? null);
            void notetakerController.SetActiveScope(ws?.PartitionId ?? null);
            controlAuditSink.ResetCache();
            const resetSummary = miniBarController.UpdateCompanionSummary({ InboxAvailable: undefined });
            trayController.SetInboxAvailable(resetSummary.InboxAvailable !== false);
            routerRef?.EmitCompanionStateChanged(resetSummary);
            shellOptions.OnWorkspaceChanged?.(ws);
        },
        OnClearPartitionStorage: (partitionId) => adapters.SessionPermissionsHost.ClearPartitionStorage?.(partitionId),
        OnClearKeychainForPartition: (partitionId) => authAdapter.ClearSession(partitionId),
        OnClearNotetakerForPartition: (partitionId) => notetakerController.ClearScopeStorage(partitionId),
    });
    shellRef = appShell;

    return {
        AppShell: appShell,
        AuthAdapter: authAdapter,
        UpdateAdapter: updateAdapter,
        NotificationManager: notificationManager,
        DeepLinkRouter: deepLinkRouter,
        TrayController: trayController,
        PinnedWidgetsManager: pinnedWidgetsManager,
        MiniBarController: miniBarController,
        MediaPermissionsManager: mediaPermissionsManager,
        ControlManager: controlManager,
        ControlBackend: controlBackend,
        NotetakerController: notetakerController,
        SetRouterHandle: (handle) => {
            routerRef = handle;
        },
        GetConsentWindow: () => standaloneConsent?.Window ?? null,
        GetStandaloneScreenPickerWindowId: () =>
            standalonePickerWindow && !standalonePickerWindow.IsDestroyed() ? standalonePickerWindow.Id : null,
        DisposeDisplayPicker: () => {
            unsubscribeDisplayMetrics?.();
            notetakerController.Dispose();
            controlConsentBinding.Dispose();
            displayPickerBinding.Dispose();
        },
    };
}

function createDesktopAudioCaptureHost(
    platform: DesktopPlatform,
    systemPreferencesHost: ElectronSystemPreferencesHost
): ElectronAudioCaptureHost {
    const backend: ElectronAudioCapturePlatformBackend =
        platform === 'darwin'
            ? 'macos-core-audio-tap'
            : platform === 'win32'
              ? 'windows-wasapi-loopback'
              : 'linux-pipewire-monitor';
    const unavailableError = (): Error =>
        new Error('Native desktop audio capture is not available in this build.');
    return {
        Backend: backend,
        CheckPermissions: async () => {
            const micStatus = systemPreferencesHost.GetMediaAccessStatus('microphone');
            const screenStatus = systemPreferencesHost.GetMediaAccessStatus('screen');
            return {
                MicGranted: micStatus === 'granted' || platform !== 'darwin',
                SystemAudioGranted: screenStatus === 'granted' || platform !== 'darwin',
            };
        },
        StartCapture: async () => {
            throw unavailableError();
        },
        PauseCapture: async () => {
            throw unavailableError();
        },
        ResumeCapture: async () => {
            throw unavailableError();
        },
        StopCapture: async () => {
            throw unavailableError();
        },
    };
}

function wireAppLifecycleCleanup(
    appHost: ElectronAppHost,
    ipcRouter: DesktopIpcRouterHandle,
    appShell: DesktopAppShell,
    controlManager?: DesktopControlHostManager,
    onDisposeExtra?: () => void
): void {
    appHost.On('window-all-closed', () => {
        if (appShell.KeepRunningInBackground && appShell.HasActiveTray && !appShell.IsQuitting) {
            return;
        }
        if (appHost.GetPlatform() !== 'darwin') {
            appHost.Quit();
        }
    });
    appHost.On('will-quit', () => {
        onDisposeExtra?.();
        ipcRouter.Dispose();
        controlManager?.Dispose();
        appShell.Dispose();
    });
}

function validateAllowedShellTargetUrl(rawUrl: string): string {
    // Validates protocol (`app://`, `https://`, or loopback `http://`) via the shared origin policy.
    NormalizeShellOrigin(rawUrl);
    return new URL(rawUrl.trim()).toString();
}

async function resolveInitialWorkspace(
    launchOptions: DesktopLaunchOptions,
    workspaceRegistry: WorkspaceRegistry,
    brandBundle: ResolvedDesktopBrandBundle,
    policy: WorkspaceValidationPolicy
): Promise<SavedWorkspaceEntry | null> {
    if (launchOptions.PreviewMode) {
        return null;
    }
    if (!IsBundledDesktopShellTarget(launchOptions.TargetUrl)) {
        const validation = ValidateWorkspaceExplorerUrl(launchOptions.TargetUrl, policy);
        if (!validation.Valid) {
            throw new DesktopSecurityError(validation.Reason);
        }
        return workspaceRegistry.Upsert({
            Name: new URL(validation.Url).host,
            ExplorerUrl: validation.Url,
            SetActive: true,
        });
    }
    const savedActive = workspaceRegistry.GetActive();
    if (savedActive) {
        return savedActive;
    }
    const brandExplorerUrl = brandBundle.RuntimeConfig.api.explorerUrl;
    if (brandExplorerUrl) {
        const validation = ValidateWorkspaceExplorerUrl(brandExplorerUrl, policy);
        if (validation.Valid) {
            return workspaceRegistry.Upsert({
                Name: brandBundle.RuntimeConfig.displayName,
                ExplorerUrl: validation.Url,
                ApiUrl: brandBundle.RuntimeConfig.api.defaultServerUrl,
                SetActive: true,
            });
        }
    }
    return null;
}

function resolveAllowedOriginsSet(
    allowedOrigins: ReadonlySet<string> | (() => ReadonlySet<string>)
): ReadonlySet<string> {
    return typeof allowedOrigins === 'function' ? allowedOrigins() : allowedOrigins;
}

function resolveWindowBoundOrigin(options: ElectronBrowserWindowOptions): string {
    const extraArgs = options.WebPreferences.AdditionalArguments;
    if (extraArgs && extraArgs.length > 0) {
        const parsed = ParsePreloadAllowedOrigins(extraArgs);
        for (const origin of parsed) {
            if (!ALLOWED_SHELL_ORIGINS.has(origin)) {
                return origin;
            }
        }
    }
    return 'app://mj-shell';
}

function mapBrowserWindowOptions(
    options: ElectronBrowserWindowOptions,
    allowDevAuth?: boolean
): object {
    const explicitArgs = options.WebPreferences.AdditionalArguments ?? [];
    const mergedArgs = [
        ...explicitArgs,
        ...(allowDevAuth !== undefined
            ? [`${PRELOAD_ALLOW_DEV_AUTH_ARG_PREFIX}${allowDevAuth ? '1' : '0'}`]
            : []),
    ];
    const partition = options.Partition ?? options.WebPreferences.Partition;
    return {
        title: options.Title,
        width: options.Width,
        height: options.Height,
        ...(options.X !== undefined ? { x: options.X } : {}),
        ...(options.Y !== undefined ? { y: options.Y } : {}),
        ...(options.MinWidth !== undefined ? { minWidth: options.MinWidth } : {}),
        ...(options.MinHeight !== undefined ? { minHeight: options.MinHeight } : {}),
        frame: options.Frame ?? false,
        ...(options.TitleBarStyle ? { titleBarStyle: options.TitleBarStyle } : {}),
        ...(options.TitleBarOverlay !== undefined ? { titleBarOverlay: options.TitleBarOverlay } : {}),
        ...(options.TrafficLightPosition
            ? { trafficLightPosition: { x: options.TrafficLightPosition.X, y: options.TrafficLightPosition.Y } }
            : {}),
        transparent: options.Transparent ?? false,
        ...(options.Transparent ? { backgroundColor: '#00000000' } : {}),
        alwaysOnTop: options.AlwaysOnTop ?? false,
        skipTaskbar: options.SkipTaskbar ?? false,
        resizable: options.Resizable ?? true,
        ...(options.Focusable !== undefined ? { focusable: options.Focusable } : {}),
        ...(options.NonActivatingPanel && process.platform === 'darwin' ? { type: 'panel' } : {}),
        ...(options.HasShadow !== undefined ? { hasShadow: options.HasShadow } : {}),
        show: options.Show ?? true,
        webPreferences: {
            contextIsolation: options.WebPreferences.ContextIsolation,
            nodeIntegration: options.WebPreferences.NodeIntegration,
            sandbox: options.WebPreferences.Sandbox,
            webSecurity: options.WebPreferences.WebSecurity,
            allowRunningInsecureContent: options.WebPreferences.AllowRunningInsecureContent,
            ...(options.WebPreferences.Preload ? { preload: options.WebPreferences.Preload } : {}),
            ...(mergedArgs.length > 0 ? { additionalArguments: mergedArgs } : {}),
            ...(partition ? { partition } : {}),
        },
    };
}

function hardenWebContentsNavigation(
    rawWin: RawElectronBrowserWindow,
    boundOrigin: string,
    extras: ElectronBrowserWindowFactoryExtras = {}
): void {
    const webContents = rawWin.webContents;
    webContents.setWindowOpenHandler?.((details) => {
        if (ClassifyWindowOpenUrl(details.url) === 'open-external') {
            void Promise.resolve(extras.OpenExternalUrl?.(details.url)).catch(() => undefined);
        }
        return { action: 'deny' };
    });
    webContents.on?.('will-navigate', (eventRaw: RuntimeValue, targetUrlRaw: RuntimeValue) => {
        const targetUrl = typeof targetUrlRaw === 'string' ? targetUrlRaw : '';
        const currentUrl = webContents.getURL?.() ?? '';
        const isRecoveringFromOffline =
            currentUrl.startsWith(DEFAULT_OFFLINE_SHELL_URL) &&
            IsAllowedWindowNavigation(targetUrl, 'app://mj-shell');
        if (!IsAllowedWindowNavigation(targetUrl, boundOrigin) && !isRecoveringFromOffline) {
            invokePreventDefault(eventRaw);
        }
    });
    webContents.on?.(
        'did-fail-load',
        (
            _eventRaw: RuntimeValue,
            errorCodeRaw: RuntimeValue,
            _desc: RuntimeValue,
            validatedUrlRaw: RuntimeValue,
            isMainFrameRaw: RuntimeValue
        ) => {
            const isMainFrame = isMainFrameRaw !== false;
            const errorCode = typeof errorCodeRaw === 'number' ? errorCodeRaw : 0;
            const validatedUrl = typeof validatedUrlRaw === 'string' ? validatedUrlRaw : '';
            const currentUrl = webContents.getURL?.() ?? '';
            // ERR_ABORTED (-3) is triggered by normal redirects/cancellations; ignore it.
            // Never redirect standalone security dialogs (consent, screen picker, control overlays) to offline.html.
            if (
                isMainFrame &&
                errorCode !== -3 &&
                !validatedUrl.startsWith(DEFAULT_OFFLINE_SHELL_URL) &&
                !isStandaloneSecurityDialogUrl(validatedUrl) &&
                !isStandaloneSecurityDialogUrl(currentUrl)
            ) {
                const offlineUrl = buildOfflineFallbackUrl(validatedUrl);
                void rawWin.loadURL(offlineUrl);
            }
        }
    );
    attachNativeContextMenuHandler(rawWin, extras);
}

const STANDALONE_SECURITY_DIALOG_PATHS: ReadonlySet<string> = new Set([
    '/control-consent.html',
    '/screen-picker.html',
    '/control-border.html',
    '/control-hud.html',
]);

function isStandaloneSecurityDialogUrl(rawUrl: string): boolean {
    const trimmed = rawUrl.trim();
    if (!trimmed) {
        return false;
    }
    try {
        const parsed = new URL(trimmed);
        return (
            parsed.protocol === 'app:' &&
            parsed.hostname.toLowerCase() === APP_SHELL_HOST &&
            STANDALONE_SECURITY_DIALOG_PATHS.has(parsed.pathname.toLowerCase())
        );
    } catch {
        return false;
    }
}

async function connectWorkspaceFromUrl(
    rawUrl: string,
    workspaceRegistry: WorkspaceRegistry,
    policy: WorkspaceValidationPolicy,
    appShell: DesktopAppShell
): Promise<JsonObject> {
    try {
        const discovered = await DiscoverWorkspaceFromUrl(rawUrl, undefined, policy);
        if (discovered.Kind === 'error') {
            return { Success: false, Error: discovered.Reason };
        }
        const validation = ValidateWorkspaceExplorerUrl(discovered.ExplorerUrl, policy);
        if (!validation.Valid) {
            return { Success: false, Error: validation.Reason };
        }
        const fallbackHost = new URL(validation.Url).host;
        const upserted = await workspaceRegistry.Upsert({
            Name: discovered.BrandSnapshot?.DisplayName ?? fallbackHost,
            ExplorerUrl: validation.Url,
            ApiUrl: discovered.ApiUrl,
            ...(discovered.BrandSnapshot ? { BrandSnapshot: discovered.BrandSnapshot } : {}),
            SetActive: true,
        });
        const connected = await appShell.ConnectToWorkspace(upserted);
        return {
            Success: true,
            Workspace: SerializeWorkspaceEntry(connected, connected.Id),
        };
    } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to connect to workspace.';
        return { Success: false, Error: message };
    }
}

function buildOfflineFallbackUrl(failedUrl: string): string {
    const trimmed = failedUrl.trim();
    if (!trimmed || IsBundledDesktopShellTarget(trimmed)) {
        return DEFAULT_OFFLINE_SHELL_URL;
    }
    return `${DEFAULT_OFFLINE_SHELL_URL}?retryUrl=${encodeURIComponent(trimmed)}`;
}

function attachNativeContextMenuHandler(
    rawWin: RawElectronBrowserWindow,
    extras: ElectronBrowserWindowFactoryExtras
): void {
    const webContents = rawWin.webContents;
    webContents.on?.('context-menu', (_eventRaw: RuntimeValue, paramsRaw: RuntimeValue) => {
        if (!extras.MenuStatic) {
            return;
        }
        const parsed = parseRawContextMenuParams(paramsRaw);
        const template = BuildNativeContextMenuTemplate({
            IsEditable: parsed.IsEditable,
            SelectionText: parsed.SelectionText,
            MisspelledWord: parsed.MisspelledWord,
            DictionarySuggestions: parsed.DictionarySuggestions,
            LinkUrl: parsed.LinkUrl,
            IsDev: !(extras.IsPackaged?.() ?? true),
            OnReplaceMisspelling: (suggestion) => webContents.replaceMisspelling?.(suggestion),
            OnOpenLinkInBrowser: (url) => {
                if (ClassifyWindowOpenUrl(url) === 'open-external') {
                    void Promise.resolve(extras.OpenExternalUrl?.(url)).catch(() => undefined);
                }
            },
            OnInspectElement: () => {
                if (parsed.X !== undefined && parsed.Y !== undefined) {
                    webContents.inspectElement?.(parsed.X, parsed.Y);
                }
            },
        });
        if (template.length === 0) {
            return;
        }
        const built = extras.MenuStatic.buildFromTemplate(template.map(mapApplicationMenuItem));
        built.popup?.({ window: rawWin });
    });
}

function parseRawContextMenuParams(raw: RuntimeValue): ElectronContextMenuParams {
    if (typeof raw !== 'object' || raw === null) {
        return {};
    }
    const isEditable = Reflect.get(raw, 'isEditable');
    const selectionText = Reflect.get(raw, 'selectionText');
    const misspelledWord = Reflect.get(raw, 'misspelledWord');
    const suggestionsRaw = Reflect.get(raw, 'dictionarySuggestions');
    const linkUrl = Reflect.get(raw, 'linkURL');
    const x = Reflect.get(raw, 'x');
    const y = Reflect.get(raw, 'y');
    return {
        ...(typeof isEditable === 'boolean' ? { IsEditable: isEditable } : {}),
        ...(typeof selectionText === 'string' ? { SelectionText: selectionText } : {}),
        ...(typeof misspelledWord === 'string' ? { MisspelledWord: misspelledWord } : {}),
        ...(Array.isArray(suggestionsRaw)
            ? { DictionarySuggestions: suggestionsRaw.filter((s): s is string => typeof s === 'string') }
            : {}),
        ...(typeof linkUrl === 'string' ? { LinkUrl: linkUrl } : {}),
        ...(typeof x === 'number' && Number.isFinite(x) ? { X: x } : {}),
        ...(typeof y === 'number' && Number.isFinite(y) ? { Y: y } : {}),
    };
}

function invokePreventDefault(eventRaw: RuntimeValue): void {
    if (typeof eventRaw === 'object' && eventRaw !== null) {
        const preventDefault = Reflect.get(eventRaw, 'preventDefault');
        if (typeof preventDefault === 'function') {
            Reflect.apply(preventDefault, eventRaw, []);
        }
    }
}

function wrapRawBrowserWindow(
    rawWin: RawElectronBrowserWindow,
    nativeImageStatic?: RawElectronNativeImageStatic
): ElectronBrowserWindow {
    return {
        Id: rawWin.id,
        LoadURL: (url: string) => rawWin.loadURL(url),
        Show: () => rawWin.show(),
        ShowInactive: rawWin.showInactive ? () => rawWin.showInactive!() : undefined,
        Hide: () => rawWin.hide(),
        Focus: () => rawWin.focus(),
        Close: () => rawWin.close(),
        Destroy: () => rawWin.destroy(),
        IsDestroyed: () => rawWin.isDestroyed(),
        IsVisible: () => rawWin.isVisible(),
        GetBounds: () => {
            const rect = rawWin.getBounds();
            return { X: rect.x, Y: rect.y, Width: rect.width, Height: rect.height };
        },
        SetBounds: (bounds: DisplayBounds) =>
            rawWin.setBounds({
                x: Math.round(bounds.X),
                y: Math.round(bounds.Y),
                width: Math.max(1, Math.round(bounds.Width)),
                height: Math.max(1, Math.round(bounds.Height)),
            }),
        SetAlwaysOnTop: (flag, level) => rawWin.setAlwaysOnTop(flag, level),
        SetIgnoreMouseEvents: rawWin.setIgnoreMouseEvents
            ? (ignore, opts) =>
                  rawWin.setIgnoreMouseEvents!(
                      ignore,
                      opts?.Forward !== undefined ? { forward: opts.Forward } : undefined
                  )
            : undefined,
        Send: (channel: string, payload: JsonValue) => rawWin.webContents.send(channel, payload),
        On: (event: ElectronWindowEventName, listener: () => void) => {
            rawWin.on(event, listener);
            return () => rawWin.removeListener?.(event, listener);
        },
        OnBeforeClose: (listener: (preventDefault: () => void) => void) => {
            const wrapped = (eventRaw: RuntimeValue): void => {
                listener(() => invokePreventDefault(eventRaw));
            };
            rawWin.on('close', wrapped);
            return () => rawWin.removeListener?.('close', wrapped);
        },
        Restore: rawWin.restore ? () => rawWin.restore!() : undefined,
        IsMinimized: rawWin.isMinimized ? () => rawWin.isMinimized!() : undefined,
        SetOverlayBadge: rawWin.setOverlayIcon
            ? (count: number, description: string = '') => {
                  const icon = createWindowsTaskbarOverlayBadge(nativeImageStatic, count);
                  rawWin.setOverlayIcon!(icon, description);
              }
            : undefined,
        Minimize: rawWin.minimize ? () => rawWin.minimize!() : undefined,
        Maximize: rawWin.maximize ? () => rawWin.maximize!() : undefined,
        Unmaximize: rawWin.unmaximize ? () => rawWin.unmaximize!() : undefined,
        IsMaximized: rawWin.isMaximized ? () => rawWin.isMaximized!() : undefined,
        IsFullScreen: rawWin.isFullScreen ? () => rawWin.isFullScreen!() : undefined,
        Reload: rawWin.webContents.reload ? () => rawWin.webContents.reload!() : undefined,
        ToggleDevTools: rawWin.webContents.toggleDevTools ? () => rawWin.webContents.toggleDevTools!() : undefined,
        GetURL: rawWin.webContents.getURL ? () => rawWin.webContents.getURL!() : undefined,
        SetTitleBarOverlay: rawWin.setTitleBarOverlay
            ? (overlay: ElectronTitleBarOverlayOptions) => rawWin.setTitleBarOverlay!(overlay)
            : undefined,
        SetWindowButtonVisibility: rawWin.setWindowButtonVisibility
            ? (visible: boolean) => rawWin.setWindowButtonVisibility!(visible)
            : undefined,
        SetWindowOpenHandler: rawWin.webContents.setWindowOpenHandler
            ? (handler) =>
                  rawWin.webContents.setWindowOpenHandler!((details) => ({
                      action: handler(details.url).Action,
                  }))
            : undefined,
        OnWillNavigate: rawWin.webContents.on
            ? (listener) => {
                  const wrapped = (eventRaw: RuntimeValue, targetUrlRaw: RuntimeValue): void => {
                      const targetUrl = typeof targetUrlRaw === 'string' ? targetUrlRaw : '';
                      listener(targetUrl, () => invokePreventDefault(eventRaw));
                  };
                  rawWin.webContents.on!('will-navigate', wrapped);
                  return () => rawWin.webContents.removeListener?.('will-navigate', wrapped);
              }
            : undefined,
        OnDidFailLoad: rawWin.webContents.on
            ? (listener) => {
                  const wrapped = (
                      _eventRaw: RuntimeValue,
                      errorCodeRaw: RuntimeValue,
                      errorDescRaw: RuntimeValue,
                      validatedUrlRaw: RuntimeValue,
                      isMainFrameRaw: RuntimeValue
                  ): void => {
                      const details: ElectronDidFailLoadDetails = {
                          ErrorCode: typeof errorCodeRaw === 'number' ? errorCodeRaw : 0,
                          ErrorDescription: typeof errorDescRaw === 'string' ? errorDescRaw : '',
                          ValidatedUrl: typeof validatedUrlRaw === 'string' ? validatedUrlRaw : '',
                          IsMainFrame: isMainFrameRaw !== false,
                      };
                      listener(details);
                  };
                  rawWin.webContents.on!('did-fail-load', wrapped);
                  return () => rawWin.webContents.removeListener?.('did-fail-load', wrapped);
              }
            : undefined,
        OnContextMenu: rawWin.webContents.on
            ? (listener) => {
                  const wrapped = (_eventRaw: RuntimeValue, paramsRaw: RuntimeValue): void => {
                      listener(parseRawContextMenuParams(paramsRaw));
                  };
                  rawWin.webContents.on!('context-menu', wrapped);
                  return () => rawWin.webContents.removeListener?.('context-menu', wrapped);
              }
            : undefined,
    };
}

function assertTrustedSenderFrame(
    event: RawElectronIpcMainEvent | null | undefined,
    allowedOrigins: ReadonlySet<string>,
    boundOrigin?: string
): string {
    const senderFrame = event?.senderFrame;
    if (!senderFrame) {
        throw new DesktopSecurityError('Rejected IPC message with missing or null senderFrame.');
    }
    const mainFrame = event.sender?.mainFrame;
    if (mainFrame && senderFrame !== mainFrame) {
        throw new DesktopSecurityError('Rejected IPC message from non-top iframe senderFrame.');
    }
    const origin = (senderFrame.origin ?? '').trim().toLowerCase();
    if (!origin || origin === 'null' || !allowedOrigins.has(origin)) {
        throw new DesktopSecurityError(`Rejected IPC message from untrusted senderFrame origin "${senderFrame.origin ?? ''}".`);
    }
    if (boundOrigin && origin !== boundOrigin && !ALLOWED_SHELL_ORIGINS.has(origin)) {
        throw new DesktopSecurityError(
            `Rejected IPC message from origin "${origin}" not bound to this window ("${boundOrigin}").`
        );
    }
    return origin;
}

function resolveSenderWindowId(
    sender: object | undefined,
    webContentsWindowIds: WeakMap<object, number>,
    BrowserWindowCtor: RawElectronBrowserWindowConstructor
): number | undefined {
    if (!sender) {
        return undefined;
    }
    const mapped = webContentsWindowIds.get(sender);
    if (mapped !== undefined) {
        return mapped;
    }
    const fromWebContents = Reflect.get(BrowserWindowCtor, 'fromWebContents');
    if (typeof fromWebContents === 'function') {
        const win = Reflect.apply(fromWebContents, BrowserWindowCtor, [sender]) as RawElectronBrowserWindow | null;
        if (win && typeof win.id === 'number') {
            return win.id;
        }
    }
    return undefined;
}

async function handleAuthCallbackDeepLink(
    authAdapter: KeychainAuthAdapter,
    link: { readonly Code?: string; readonly State?: string; readonly Error?: string; readonly ErrorDescription?: string },
    routerRef: DesktopIpcRouterHandle | null,
    controlManager?: DesktopControlHostManager
): Promise<void> {
    try {
        const session = await authAdapter.HandleAuthCallback(link);
        routerRef?.EmitAuthSessionChanged({
            Authenticated: true,
            ServerUrl: session.ServerUrl,
            Provider: session.Provider,
        });
        void controlManager?.FlushPendingAuditEntries();
    } catch (err) {
        const message = err instanceof Error ? err.message : 'OAuth PKCE sign-in failed.';
        routerRef?.EmitAuthSessionChanged({
            Authenticated: false,
            Error: message,
        });
    }
}

function isRawElectronDisplay(value: RuntimeValue): value is RawElectronDisplay {
    if (typeof value !== 'object' || value === null) {
        return false;
    }
    const id = Reflect.get(value, 'id');
    const bounds = Reflect.get(value, 'bounds');
    const workArea = Reflect.get(value, 'workArea');
    const scaleFactor = Reflect.get(value, 'scaleFactor');
    return (
        typeof id === 'number' &&
        typeof scaleFactor === 'number' &&
        extractDisplayBounds(bounds) !== undefined &&
        extractDisplayBounds(workArea) !== undefined
    );
}

function mapRawDisplay(display: RawElectronDisplay): ElectronDisplay {
    return {
        Id: String(display.id),
        Bounds: {
            X: display.bounds.x,
            Y: display.bounds.y,
            Width: display.bounds.width,
            Height: display.bounds.height,
            ScaleFactor: display.scaleFactor,
            DisplayId: String(display.id),
        },
        WorkArea: {
            X: display.workArea.x,
            Y: display.workArea.y,
            Width: display.workArea.width,
            Height: display.workArea.height,
            ScaleFactor: display.scaleFactor,
            DisplayId: String(display.id),
        },
        ScaleFactor: display.scaleFactor,
    };
}

function extractAppEventPayload(event: ElectronAppEventName, args: readonly RuntimeValue[]): ElectronAppEventPayload | undefined {
    if (event === 'open-url' && typeof args[1] === 'string') {
        return { Url: args[1] };
    }
    if (event === 'second-instance' && Array.isArray(args[1])) {
        const argv = args[1].filter((item): item is string => typeof item === 'string');
        const workingDir = typeof args[2] === 'string' ? args[2] : undefined;
        return { Argv: argv, WorkingDirectory: workingDir };
    }
    return undefined;
}

function extractDisplayBounds(raw: RuntimeValue): DisplayBounds | undefined {
    if (typeof raw !== 'object' || raw === null) {
        return undefined;
    }
    const x = Reflect.get(raw, 'x');
    const y = Reflect.get(raw, 'y');
    const width = Reflect.get(raw, 'width');
    const height = Reflect.get(raw, 'height');
    if (typeof x === 'number' && typeof y === 'number' && typeof width === 'number' && typeof height === 'number') {
        return { X: x, Y: y, Width: width, Height: height };
    }
    return undefined;
}

function mapRawUpdaterPayload(rawPayload?: object): ElectronAutoUpdaterEventPayload | undefined {
    if (!rawPayload) {
        return undefined;
    }
    const version = Reflect.get(rawPayload, 'version');
    const releaseNotesUrl = Reflect.get(rawPayload, 'releaseNotesUrl');
    const percent = Reflect.get(rawPayload, 'percent');
    const bytesPerSecond = Reflect.get(rawPayload, 'bytesPerSecond');
    const transferred = Reflect.get(rawPayload, 'transferred');
    const total = Reflect.get(rawPayload, 'total');
    const message = Reflect.get(rawPayload, 'message');
    const code = Reflect.get(rawPayload, 'code');
    return {
        ...(typeof version === 'string' ? { Version: version } : {}),
        ...(typeof releaseNotesUrl === 'string' ? { ReleaseNotesUrl: releaseNotesUrl } : {}),
        ...(typeof percent === 'number'
            ? {
                  Progress: {
                      Percent: percent,
                      ...(typeof bytesPerSecond === 'number' ? { BytesPerSecond: bytesPerSecond } : {}),
                      ...(typeof transferred === 'number' ? { TransferredBytes: transferred } : {}),
                      ...(typeof total === 'number' ? { TotalBytes: total } : {}),
                  },
              }
            : {}),
        ...(typeof message === 'string' ? { ErrorMessage: message } : {}),
        ...(typeof code === 'string' ? { ErrorCode: code } : {}),
    };
}

function resolveNodePlatform(): DesktopPlatform {
    if (process.platform === 'darwin' || process.platform === 'win32' || process.platform === 'linux') {
        return process.platform;
    }
    return 'linux';
}

/** Resolves the default self-contained CommonJS preload bundle path (`dist/preload/electron-preload.cjs`). */
export function ResolveDefaultPreloadScriptPath(): string {
    return resolve(dirname(fileURLToPath(import.meta.url)), '../preload/electron-preload.cjs');
}

/** Resolves the narrow screen-picker preload (`dist/preload/screen-picker-preload.cjs`). */
export function ResolveDefaultScreenPickerPreloadScriptPath(): string {
    return resolve(dirname(fileURLToPath(import.meta.url)), '../preload/screen-picker-preload.cjs');
}

/** Resolves the default compiled Angular desktop renderer output directory (`dist/renderer`). */
export function ResolveDefaultRendererDistDir(): string {
    return resolve(dirname(fileURLToPath(import.meta.url)), '../renderer');
}

function resolveDefaultPreviewHtmlPath(): string {
    return resolve(dirname(fileURLToPath(import.meta.url)), '../../src/renderer/desktop-preview.html');
}

function resolveDefaultPreviewScriptPath(): string {
    return resolve(dirname(fileURLToPath(import.meta.url)), '../../src/renderer/desktop-preview.js');
}

function resolveDefaultOfflineHtmlPath(): string {
    return resolve(dirname(fileURLToPath(import.meta.url)), '../../src/renderer/offline.html');
}

function resolveDefaultOfflineScriptPath(): string {
    return resolve(dirname(fileURLToPath(import.meta.url)), '../../src/renderer/offline.js');
}

function resolveDefaultScreenPickerHtmlPath(): string {
    return resolve(dirname(fileURLToPath(import.meta.url)), '../../src/renderer/screen-picker.html');
}

function resolveDefaultScreenPickerScriptPath(): string {
    return resolve(dirname(fileURLToPath(import.meta.url)), '../../src/renderer/screen-picker.js');
}

async function registerScreenPickerAssets(
    handler: LocalAssetProtocolHandler,
    htmlPath: string | undefined,
    scriptPath: string | undefined
): Promise<void> {
    const resolvedHtml = htmlPath ?? resolveDefaultScreenPickerHtmlPath();
    if (existsSync(resolvedHtml)) {
        const screenPickerHtml = await readFile(resolvedHtml, 'utf8');
        await handler.RegisterTextAsset(
            'screen-picker.html',
            screenPickerHtml,
            'text/html; charset=utf-8',
            'sha384',
            APP_SHELL_HOST
        );
    }
    const resolvedScript = scriptPath ?? resolveDefaultScreenPickerScriptPath();
    if (existsSync(resolvedScript)) {
        const screenPickerScript = await readFile(resolvedScript, 'utf8');
        await handler.RegisterTextAsset(
            'screen-picker.js',
            screenPickerScript,
            'application/javascript; charset=utf-8',
            'sha384',
            APP_SHELL_HOST
        );
    }
}

function loadElectronMainModuleSync(): RawElectronMainModule {
    // Electron exposes its main-process built-in module synchronously via CommonJS `require('electron')`.
    // Loading synchronously guarantees `protocol.registerSchemesAsPrivileged` runs before `app.ready`.
    const req = createRequire(import.meta.url);
    const raw: RuntimeValue = req(ELECTRON_MODULE_SPECIFIER) as RuntimeValue;
    if (typeof raw !== 'object' || raw === null) {
        throw new Error('Failed to load Electron main-process module.');
    }
    return {
        App: expectObjectProperty<RawElectronApp>(raw, 'app'),
        BrowserWindow: expectConstructorProperty<RawElectronBrowserWindowConstructor>(raw, 'BrowserWindow'),
        Screen: expectObjectProperty<RawElectronScreen>(raw, 'screen'),
        Protocol: expectObjectProperty<RawElectronProtocol>(raw, 'protocol'),
        SafeStorage: expectObjectProperty<RawElectronSafeStorage>(raw, 'safeStorage'),
        GlobalShortcut: expectObjectProperty<RawElectronGlobalShortcut>(raw, 'globalShortcut'),
        Tray: optionalConstructorProperty<new (icon: string | object) => RawElectronTray>(raw, 'Tray'),
        Menu: optionalObjectProperty<RawElectronMenu>(raw, 'Menu'),
        NativeImage: optionalObjectProperty<RawElectronNativeImageStatic>(raw, 'nativeImage'),
        Notification: expectConstructorProperty<RawElectronNotificationConstructor>(raw, 'Notification'),
        IpcMain: expectObjectProperty<RawElectronIpcMain>(raw, 'ipcMain'),
        Shell: expectObjectProperty<RawElectronShell>(raw, 'shell'),
        DesktopCapturer: optionalObjectProperty<RawElectronDesktopCapturer>(raw, 'desktopCapturer'),
        SystemPreferences: optionalObjectProperty<RawElectronSystemPreferences>(raw, 'systemPreferences'),
        Session: optionalObjectProperty<RawElectronSessionModule>(raw, 'session'),
    };
}

async function tryLoadOptionalAutoUpdater(): Promise<RawElectronAutoUpdater | undefined> {
    try {
        // dynamic-import: 'electron-updater' is an optional desktop runtime dependency loaded only when packaged.
        const raw: RuntimeValue = await import(ELECTRON_UPDATER_SPECIFIER);
        if (typeof raw === 'object' && raw !== null) {
            const direct = Reflect.get(raw, 'autoUpdater');
            if (typeof direct === 'object' && direct !== null) {
                return direct as RawElectronAutoUpdater;
            }
            const defaultExport = Reflect.get(raw, 'default');
            if (typeof defaultExport === 'object' && defaultExport !== null) {
                const nested = Reflect.get(defaultExport, 'autoUpdater');
                if (typeof nested === 'object' && nested !== null) {
                    return nested as RawElectronAutoUpdater;
                }
            }
        }
        return undefined;
    } catch {
        return undefined;
    }
}

function expectObjectProperty<T extends object>(source: object, key: string): T {
    const val = Reflect.get(source, key);
    if (typeof val !== 'object' || val === null) {
        throw new Error(`Electron module is missing required object "${key}".`);
    }
    return val as T;
}

function expectConstructorProperty<T extends abstract new (...args: never[]) => object>(source: object, key: string): T {
    const val = Reflect.get(source, key);
    if (typeof val !== 'function') {
        throw new Error(`Electron module is missing required constructor "${key}".`);
    }
    return val as T;
}

function optionalObjectProperty<T extends object>(source: object, key: string): T | undefined {
    const val = Reflect.get(source, key);
    return typeof val === 'object' && val !== null ? (val as T) : undefined;
}

function optionalConstructorProperty<T extends abstract new (...args: never[]) => object>(
    source: object,
    key: string
): T | undefined {
    const val = Reflect.get(source, key);
    return typeof val === 'function' ? (val as T) : undefined;
}

/**
 * Detects whether this module was launched directly as the Electron main entry point,
 * resilient to prepended Chromium / Playwright inspector flags (`--inspect=0`,
 * `--remote-debugging-port=0`, etc.), symlinks, package-directory invocations, and
 * packaged `.app`/`.exe`/`AppImage` `app.asar` launches where `process.argv` carries no script path.
 */
export function IsExecutedAsElectronMainEntry(
    argv: readonly string[] = typeof process !== 'undefined' ? process.argv : [],
    moduleUrl: string = import.meta.url,
    versions: Readonly<Record<string, string | undefined>> | undefined =
        typeof process !== 'undefined' ? process.versions : undefined,
    isDefaultApp: boolean | undefined = typeof process !== 'undefined'
        ? Boolean(Reflect.get(process, 'defaultApp'))
        : undefined
): boolean {
    if (!versions || typeof versions !== 'object' || !('electron' in versions) || !versions.electron) {
        return false;
    }
    if (argv.length < 1) {
        return false;
    }
    const entryFile = canonicalizePath(fileURLToPath(moduleUrl));

    // Packaged Electron apps load `package.json`'s `"main"` inside `app.asar` directly without
    // passing a script path in `process.argv` (and `process.defaultApp` is false/undefined).
    if (!isDefaultApp && isPackagedAsarMainEntry(entryFile)) {
        return true;
    }

    let sawPositionalArg = false;
    for (let i = 1; i < argv.length; i++) {
        const candidate = argv[i];
        if (!candidate || candidate.startsWith('-')) {
            continue;
        }
        sawPositionalArg = true;
        if (matchesElectronMainEntry(candidate, entryFile)) {
            return true;
        }
    }

    // Packaged Electron binary invoked directly (or with only `--flags`) has no positional script arg.
    if (!isDefaultApp && !sawPositionalArg && argv.length >= 1) {
        return true;
    }

    return false;
}

function isPackagedAsarMainEntry(entryFile: string): boolean {
    const normalized = entryFile.replace(/\\/g, '/').toLowerCase();
    return normalized.includes('/app.asar/') || normalized.includes('/app.asar.unpacked/');
}

function matchesElectronMainEntry(candidate: string, entryFile: string): boolean {
    if (canonicalizePath(candidate) === entryFile) {
        return true;
    }
    const asPackageMain = canonicalizePath(resolve(candidate, 'dist', 'main', 'electron-main.js'));
    return asPackageMain === entryFile;
}

function canonicalizePath(filePath: string): string {
    const resolved = resolve(filePath);
    try {
        return realpathSync(resolved);
    } catch {
        return resolved;
    }
}

if (IsExecutedAsElectronMainEntry()) {
    void StartDesktopElectronApp().catch((err: RuntimeValue) => {
        console.error('[DesktopApp] Fatal Electron startup error:', err);
        if (typeof process !== 'undefined') {
            process.exit(1);
        }
    });
}
