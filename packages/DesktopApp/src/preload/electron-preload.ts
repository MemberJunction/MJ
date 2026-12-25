/**
 * @fileoverview Real Electron preload runtime entrypoint for `@memberjunction/desktop-app`.
 *
 * Dynamically binds Electron's `contextBridge` and `ipcRenderer` behind
 * {@link ElectronContextBridgeHost} and {@link ElectronIpcRendererHost}, resolves the
 * live renderer `PreloadFrameContext` from `window.location`, and calls
 * {@link RegisterDesktopPreloadBridge} so opaque-origin `#5257` iframes and untrusted
 * origins are denied `window.mjDesktopBridge`.
 */

import type { JsonValue, RuntimeValue } from '@memberjunction/interactive-component-types';
import type {
    DesktopPlatform,
    ElectronContextBridgeHost,
    ElectronIpcRendererHost,
} from '../contracts/electron-host.js';
import {
    AssertTrustedShellFrame,
    DesktopSecurityError,
    ParsePreloadAllowDevAuth,
    ParsePreloadAllowedOrigins,
    RegisterDesktopPreloadBridge,
    type DesktopPreloadBridgeApi,
    type PreloadFrameContext,
} from './desktop-preload-bridge.js';

declare const require: ((moduleId: string) => RuntimeValue) | undefined;

const ELECTRON_MODULE_SPECIFIER = 'electron';

/** Minimal raw Electron `contextBridge` surface bound at runtime. */
export interface RawElectronContextBridge {
    // case-violation-ok-legacy-back-compat: mirrors Electron contextBridge API
    exposeInMainWorld(apiKey: string, api: object): void;
}

/** Minimal raw Electron `ipcRenderer` surface bound at runtime. */
export interface RawElectronIpcRenderer {
    // case-violation-ok-legacy-back-compat: mirrors Electron ipcRenderer API
    invoke(channel: string, payload?: JsonValue): Promise<JsonValue | void>;
    // case-violation-ok-legacy-back-compat: mirrors Electron ipcRenderer API
    send(channel: string, payload?: JsonValue): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron ipcRenderer API
    on(channel: string, listener: (event: object, payload?: JsonValue) => void): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron ipcRenderer API
    removeListener(channel: string, listener: (event: object, payload?: JsonValue) => void): void;
}

/** Minimal raw Electron module subset required by the preload runtime. */
export interface RawElectronPreloadModule {
    readonly ContextBridge: RawElectronContextBridge;
    readonly IpcRenderer: RawElectronIpcRenderer;
}

/** Minimal browser `window` subset inspected to construct {@link PreloadFrameContext}. */
export interface PreloadWindowContextLike {
    readonly Location?: {
        readonly Origin?: string;
        readonly Href?: string;
    };
    readonly IsTopFrame?: boolean;
}

/** Options configuring {@link BootstrapElectronPreload} and {@link BootstrapElectronPreloadSync}. */
export interface BootstrapElectronPreloadOptions {
    readonly ElectronModule?: RawElectronPreloadModule;
    readonly FrameContext?: PreloadFrameContext;
    readonly Platform?: DesktopPlatform;
    readonly AllowedOrigins?: ReadonlySet<string>;
    readonly AllowDevAuth?: boolean;
    readonly Argv?: readonly string[];
}

/** Wraps Electron's `contextBridge` behind {@link ElectronContextBridgeHost}. */
export function CreateElectronContextBridgeHost(
    contextBridge: RawElectronContextBridge
): ElectronContextBridgeHost {
    return {
        ExposeInMainWorld<T extends object>(apiKey: string, api: Readonly<T>): void {
            contextBridge.exposeInMainWorld(apiKey, api);
        },
    };
}

/** Wraps Electron's `ipcRenderer` behind {@link ElectronIpcRendererHost}. */
export function CreateElectronIpcRendererHost(
    ipcRenderer: RawElectronIpcRenderer
): ElectronIpcRendererHost {
    return {
        Invoke(channel: string, payload?: JsonValue): Promise<JsonValue | void> {
            return ipcRenderer.invoke(channel, payload);
        },
        Send(channel: string, payload?: JsonValue): void {
            ipcRenderer.send(channel, payload);
        },
        On(channel: string, listener: (payload: JsonValue | undefined) => void): () => void {
            const wrapped = (_event: object, payload?: JsonValue): void => {
                listener(payload);
            };
            ipcRenderer.on(channel, wrapped);
            return () => {
                ipcRenderer.removeListener(channel, wrapped);
            };
        },
    };
}

/**
 * Resolves {@link PreloadFrameContext} from the current browser window (or injected mock),
 * failing closed with opaque `'null'` origin when location metadata is unavailable.
 */
export function ResolvePreloadFrameContext(windowOverride?: PreloadWindowContextLike): PreloadFrameContext {
    if (windowOverride) {
        return {
            Origin: windowOverride.Location?.Origin ?? 'null',
            Href: windowOverride.Location?.Href ?? '',
            IsTopFrame: windowOverride.IsTopFrame ?? false,
        };
    }
    if (typeof window === 'undefined' || !window.location) {
        return {
            Origin: 'null',
            Href: '',
            IsTopFrame: false,
        };
    }
    let isTopFrame = false;
    try {
        isTopFrame = window.self === window.top;
    } catch {
        isTopFrame = false;
    }
    return {
        Origin: window.location.origin ?? 'null',
        Href: window.location.href ?? '',
        IsTopFrame: isTopFrame,
    };
}

/**
 * Resolves the active {@link DesktopPlatform} safely across sandboxed Electron preloads
 * and Node test runners.
 */
export function ResolvePreloadPlatform(explicitPlatform?: DesktopPlatform): DesktopPlatform {
    if (explicitPlatform) {
        return explicitPlatform;
    }
    if (typeof process !== 'undefined' && typeof process.platform === 'string') {
        if (process.platform === 'darwin' || process.platform === 'win32' || process.platform === 'linux') {
            return process.platform;
        }
    }
    return 'linux';
}

/**
 * Resolves the trusted origin allowlist for the preload runtime, combining the baseline
 * `app://mj-shell` origin with any validated `--mj-allowed-origins=...`
 * arguments supplied by the Electron main process.
 */
export function ResolvePreloadAllowedOrigins(options: {
    readonly AllowedOrigins?: ReadonlySet<string>;
    readonly Argv?: readonly string[];
} = {}): ReadonlySet<string> {
    if (options.AllowedOrigins) {
        return options.AllowedOrigins;
    }
    return ParsePreloadAllowedOrigins(options.Argv ?? readPreloadProcessArgv());
}

/**
 * Synchronously enforces frame origin trust (top frame only, unified allowlist) and exposes
 * the frozen `window.mjDesktopBridge` surface using Electron `contextBridge` and `ipcRenderer`.
 * Used directly by the bundled CJS preload entrypoint so `window.mjDesktopBridge` is bound
 * deterministically before any renderer document script executes.
 */
export function BootstrapElectronPreloadSync(
    options: BootstrapElectronPreloadOptions = {}
): DesktopPreloadBridgeApi {
    const frameContext = options.FrameContext ?? ResolvePreloadFrameContext();
    const platform = ResolvePreloadPlatform(options.Platform);
    const argv = options.Argv ?? readPreloadProcessArgv();
    const allowedOrigins = ResolvePreloadAllowedOrigins({
        AllowedOrigins: options.AllowedOrigins,
        Argv: argv,
    });
    const allowDevAuth = options.AllowDevAuth ?? ParsePreloadAllowDevAuth(argv);

    // Fail closed prior to resolving or binding any Electron preload APIs.
    AssertTrustedShellFrame(frameContext, allowedOrigins);

    const electronModule = options.ElectronModule ?? loadElectronPreloadModuleSync();
    return RegisterDesktopPreloadBridge({
        ContextBridge: CreateElectronContextBridgeHost(electronModule.ContextBridge),
        IpcRenderer: CreateElectronIpcRendererHost(electronModule.IpcRenderer),
        Platform: platform,
        FrameContext: frameContext,
        AllowedOrigins: allowedOrigins,
        AllowDevAuth: allowDevAuth,
    });
}

/**
 * Enforces frame origin trust (top frame only, unified allowlist) and exposes
 * the frozen `window.mjDesktopBridge` surface using real Electron `contextBridge` and `ipcRenderer`.
 */
export async function BootstrapElectronPreload(
    options: BootstrapElectronPreloadOptions = {}
): Promise<DesktopPreloadBridgeApi> {
    if (options.ElectronModule || typeof require === 'function') {
        return BootstrapElectronPreloadSync(options);
    }
    const frameContext = options.FrameContext ?? ResolvePreloadFrameContext();
    const platform = ResolvePreloadPlatform(options.Platform);
    const argv = options.Argv ?? readPreloadProcessArgv();
    const allowedOrigins = ResolvePreloadAllowedOrigins({
        AllowedOrigins: options.AllowedOrigins,
        Argv: argv,
    });
    const allowDevAuth = options.AllowDevAuth ?? ParsePreloadAllowDevAuth(argv);

    // Fail closed prior to resolving or binding any Electron preload APIs.
    AssertTrustedShellFrame(frameContext, allowedOrigins);

    const electronModule = await loadElectronPreloadModuleAsync();
    return RegisterDesktopPreloadBridge({
        ContextBridge: CreateElectronContextBridgeHost(electronModule.ContextBridge),
        IpcRenderer: CreateElectronIpcRendererHost(electronModule.IpcRenderer),
        Platform: platform,
        FrameContext: frameContext,
        AllowedOrigins: allowedOrigins,
        AllowDevAuth: allowDevAuth,
    });
}

function readPreloadProcessArgv(): readonly string[] {
    if (typeof process === 'undefined' || !Array.isArray(process.argv)) {
        return [];
    }
    return process.argv;
}

function loadElectronPreloadModuleSync(): RawElectronPreloadModule {
    if (typeof require !== 'function') {
        throw new DesktopSecurityError('CommonJS require is unavailable in Electron preload runtime.');
    }
    const rawModule = require('electron');
    return parseRawElectronPreloadModule(rawModule);
}

async function loadElectronPreloadModuleAsync(): Promise<RawElectronPreloadModule> {
    // dynamic-import: 'electron' is supplied solely by the Electron host binary at runtime
    // and intentionally excluded from package.json so headless CI never downloads binaries.
    const rawModule: RuntimeValue = await import(ELECTRON_MODULE_SPECIFIER);
    return parseRawElectronPreloadModule(rawModule);
}

function parseRawElectronPreloadModule(rawModule: RuntimeValue): RawElectronPreloadModule {
    if (typeof rawModule !== 'object' || rawModule === null) {
        throw new DesktopSecurityError('Electron preload module failed to load.');
    }
    const contextBridge = Reflect.get(rawModule, 'contextBridge');
    const ipcRenderer = Reflect.get(rawModule, 'ipcRenderer');
    if (!isRawContextBridge(contextBridge) || !isRawIpcRenderer(ipcRenderer)) {
        throw new DesktopSecurityError('Electron preload module does not expose contextBridge and ipcRenderer.');
    }
    return {
        ContextBridge: contextBridge,
        IpcRenderer: ipcRenderer,
    };
}

function isRawContextBridge(value: RuntimeValue): value is RawElectronContextBridge {
    return (
        typeof value === 'object' &&
        value !== null &&
        typeof Reflect.get(value, 'exposeInMainWorld') === 'function'
    );
}

function isRawIpcRenderer(value: RuntimeValue): value is RawElectronIpcRenderer {
    return (
        typeof value === 'object' &&
        value !== null &&
        typeof Reflect.get(value, 'invoke') === 'function' &&
        typeof Reflect.get(value, 'send') === 'function' &&
        typeof Reflect.get(value, 'on') === 'function' &&
        typeof Reflect.get(value, 'removeListener') === 'function'
    );
}

function isElectronRendererPreloadRuntime(): boolean {
    if (typeof window === 'undefined' || typeof process === 'undefined') {
        return false;
    }
    const versions = process.versions;
    const processType = Reflect.get(process, 'type');
    return typeof versions === 'object' && versions !== null && 'electron' in versions && processType === 'renderer';
}

if (isElectronRendererPreloadRuntime()) {
    try {
        BootstrapElectronPreloadSync();
    } catch (err) {
        if (!(err instanceof DesktopSecurityError)) {
            console.error('[MJDesktopPreload] Failed to bootstrap preload bridge:', err);
        }
    }
}
