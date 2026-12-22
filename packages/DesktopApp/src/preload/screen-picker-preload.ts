/**
 * @fileoverview Narrow Electron preload for the standalone screen-share picker window.
 *
 * Exposes only display-picker IPC under `window.mjScreenPicker`. The full `mjDesktopBridge`
 * surface is never installed here. The frame must be the top-level document at exactly
 * `app://mj-shell/screen-picker.html`.
 */

import type { JsonObject, JsonValue, RuntimeValue } from '@memberjunction/interactive-component-types';
import type { ElectronContextBridgeHost, ElectronIpcRendererHost } from '../contracts/electron-host.js';
import { DESKTOP_IPC_CHANNELS, DesktopSecurityError, type PreloadFrameContext } from './desktop-preload-bridge.js';

declare const require: ((moduleId: string) => RuntimeValue) | undefined;

/** `contextBridge` key for the standalone picker. Distinct from `mjDesktopBridge`. */
export const SCREEN_PICKER_BRIDGE_GLOBAL_KEY = 'mjScreenPicker' as const;

/** Pathname the picker document must occupy on `app://mj-shell`. */
export const SCREEN_PICKER_PAGE_PATH = '/screen-picker.html';

/** Exact origin authorized to receive the picker bridge. */
export const SCREEN_PICKER_ORIGIN = 'app://mj-shell';

/** Upper bound for picker request ids accepted across the preload boundary. */
const MAX_PICKER_REQUEST_ID_LENGTH = 128; // Pending picker ids are UUIDs; reject oversized IPC strings

/** Upper bound for desktopCapturer source ids accepted by the picker preload. */
const MAX_CAPTURE_SOURCE_ID_LENGTH = 256; // Electron screen:/window: ids are short tokens

const SCREEN_PICKER_CHANNELS: ReadonlySet<string> = new Set([
    DESKTOP_IPC_CHANNELS.MediaSelectDisplaySource,
    DESKTOP_IPC_CHANNELS.MediaCancelDisplaySelection,
    DESKTOP_IPC_CHANNELS.MediaDisplayPickerRequested,
    DESKTOP_IPC_CHANNELS.MediaDisplayPickerDismissed,
]);

const CAPTURE_SOURCE_ID_PATTERN = /^(screen|window):/i;

/** Frozen picker API installed on `window.mjScreenPicker`. */
export interface ScreenPickerPreloadApi {
    Share(requestId: string, sourceId: string, includeAudio: boolean, allowControl?: boolean): Promise<boolean>;
    Cancel(requestId: string): Promise<boolean>;
    OnDisplayPickerRequested(listener: (payload: JsonObject) => void): () => void;
    OnDisplayPickerDismissed(listener: (payload: JsonObject) => void): () => void;
}

/** Minimal raw Electron `contextBridge` surface bound at runtime. */
interface RawElectronContextBridge {
    // case-violation-ok-legacy-back-compat: mirrors Electron contextBridge API
    exposeInMainWorld(apiKey: string, api: object): void;
}

/** Minimal raw Electron `ipcRenderer` surface bound at runtime. */
interface RawElectronIpcRenderer {
    // case-violation-ok-legacy-back-compat: mirrors Electron ipcRenderer API
    invoke(channel: string, payload?: JsonValue): Promise<JsonValue | void>;
    // case-violation-ok-legacy-back-compat: mirrors Electron ipcRenderer API
    on(channel: string, listener: (event: object, payload?: JsonValue) => void): void;
    // case-violation-ok-legacy-back-compat: mirrors Electron ipcRenderer API
    removeListener(channel: string, listener: (event: object, payload?: JsonValue) => void): void;
}

/**
 * Rejects every IPC channel except the four display-picker channels this window needs.
 * Control, auth, and the rest of `mjDesktopBridge` stay unreachable.
 */
export function ValidateScreenPickerChannel(channel: string): string {
    if (!SCREEN_PICKER_CHANNELS.has(channel)) {
        throw new DesktopSecurityError(`Unauthorized IPC channel "${channel}" rejected by screen picker preload.`);
    }
    return channel;
}

/**
 * Accepts only the top-level bundled picker document.
 * Userinfo, other `app://` hosts, nested frames, and any other pathname are denied.
 */
export function AssertScreenPickerFrame(frame: PreloadFrameContext | null | undefined): void {
    if (!frame || typeof frame !== 'object') {
        throw new DesktopSecurityError('Missing frame security context; screen picker preload denied.');
    }
    if (!frame.IsTopFrame) {
        throw new DesktopSecurityError('Screen picker preload cannot be exposed to nested frames.');
    }
    if (frame.Origin !== SCREEN_PICKER_ORIGIN) {
        throw new DesktopSecurityError(`Untrusted origin "${frame.Origin ?? ''}" denied screen picker preload.`);
    }
    let parsed: URL;
    try {
        parsed = new URL(frame.Href);
    } catch {
        throw new DesktopSecurityError('Malformed screen picker frame URL.');
    }
    if (parsed.protocol !== 'app:' || parsed.hostname.toLowerCase() !== 'mj-shell') {
        throw new DesktopSecurityError(`Untrusted screen picker host "${parsed.host}" denied.`);
    }
    if (parsed.username.length > 0 || parsed.password.length > 0) {
        throw new DesktopSecurityError('Screen picker frame URLs must not include userinfo.');
    }
    if (parsed.pathname !== SCREEN_PICKER_PAGE_PATH) {
        throw new DesktopSecurityError(`Screen picker preload denied for pathname "${parsed.pathname}".`);
    }
}

/** Installs the frozen picker API after the frame check. Does not expose `mjDesktopBridge`. */
export function RegisterScreenPickerPreloadBridge(params: {
    readonly ContextBridge: ElectronContextBridgeHost;
    readonly IpcRenderer: ElectronIpcRendererHost;
    readonly FrameContext: PreloadFrameContext;
}): ScreenPickerPreloadApi {
    AssertScreenPickerFrame(params.FrameContext);
    const api = createFrozenPickerApi(params.IpcRenderer);
    params.ContextBridge.ExposeInMainWorld(SCREEN_PICKER_BRIDGE_GLOBAL_KEY, api);
    return api;
}

function createFrozenPickerApi(ipcRenderer: ElectronIpcRendererHost): ScreenPickerPreloadApi {
    const api: ScreenPickerPreloadApi = {
        Share: async (requestId: string, sourceId: string, includeAudio: boolean, allowControl?: boolean) => {
            const safeRequestId = expectPickerRequestId(requestId);
            const safeSourceId = expectCaptureSourceId(sourceId);
            const result = await invokePicker(ipcRenderer, DESKTOP_IPC_CHANNELS.MediaSelectDisplaySource, {
                RequestId: safeRequestId,
                SourceId: safeSourceId,
                IncludeAudio: includeAudio === true,
                ...(allowControl === true ? { AllowControl: true } : {}),
            });
            return result === true;
        },
        Cancel: async (requestId: string) => {
            const safeRequestId = expectPickerRequestId(requestId);
            const result = await invokePicker(
                ipcRenderer,
                DESKTOP_IPC_CHANNELS.MediaCancelDisplaySelection,
                safeRequestId
            );
            return result === true;
        },
        OnDisplayPickerRequested: (listener: (payload: JsonObject) => void) =>
            subscribePicker(ipcRenderer, DESKTOP_IPC_CHANNELS.MediaDisplayPickerRequested, (payload) => {
                if (isPlainJsonObject(payload)) {
                    listener(payload);
                }
            }),
        OnDisplayPickerDismissed: (listener: (payload: JsonObject) => void) =>
            subscribePicker(ipcRenderer, DESKTOP_IPC_CHANNELS.MediaDisplayPickerDismissed, (payload) => {
                if (isPlainJsonObject(payload)) {
                    listener(payload);
                }
            }),
    };
    return Object.freeze(api);
}

function expectPickerRequestId(value: string): string {
    if (typeof value !== 'string') {
        throw new DesktopSecurityError('Screen picker request id must be a string.');
    }
    const trimmed = value.trim();
    if (trimmed.length === 0 || trimmed.length > MAX_PICKER_REQUEST_ID_LENGTH) {
        throw new DesktopSecurityError('Screen picker request id is empty or too long.');
    }
    return trimmed;
}

function expectCaptureSourceId(value: string): string {
    if (typeof value !== 'string') {
        throw new DesktopSecurityError('Screen picker source id must be a string.');
    }
    const trimmed = value.trim();
    if (
        trimmed.length === 0 ||
        trimmed.length > MAX_CAPTURE_SOURCE_ID_LENGTH ||
        !CAPTURE_SOURCE_ID_PATTERN.test(trimmed)
    ) {
        throw new DesktopSecurityError(`Screen picker source id "${value}" is not a screen or window id.`);
    }
    return trimmed;
}

async function invokePicker(
    ipcRenderer: ElectronIpcRendererHost,
    channel: string,
    payload?: JsonValue
): Promise<JsonValue | undefined> {
    const validated = ValidateScreenPickerChannel(channel);
    const result = await ipcRenderer.Invoke(validated, payload);
    return result === undefined ? undefined : result;
}

function subscribePicker(
    ipcRenderer: ElectronIpcRendererHost,
    channel: string,
    listener: (payload: JsonValue | undefined) => void
): () => void {
    const validated = ValidateScreenPickerChannel(channel);
    const unsubscribe = ipcRenderer.On(validated, listener);
    let active = true;
    return () => {
        if (!active) {
            return;
        }
        active = false;
        unsubscribe();
    };
}

function isPlainJsonObject(value: JsonValue | undefined): value is JsonObject {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isElectronRendererPreloadRuntime(): boolean {
    if (typeof window === 'undefined' || typeof process === 'undefined') {
        return false;
    }
    const versions = process.versions;
    const processType = Reflect.get(process, 'type');
    return typeof versions === 'object' && versions !== null && 'electron' in versions && processType === 'renderer';
}

function loadElectronPreloadModuleSync(): { ContextBridge: RawElectronContextBridge; IpcRenderer: RawElectronIpcRenderer } {
    if (typeof require !== 'function') {
        throw new DesktopSecurityError('CommonJS require is unavailable in the screen picker preload.');
    }
    const rawModule = require('electron');
    if (typeof rawModule !== 'object' || rawModule === null) {
        throw new DesktopSecurityError('Electron preload module failed to load.');
    }
    const contextBridge = Reflect.get(rawModule, 'contextBridge');
    const ipcRenderer = Reflect.get(rawModule, 'ipcRenderer');
    if (!isRawContextBridge(contextBridge) || !isRawIpcRenderer(ipcRenderer)) {
        throw new DesktopSecurityError('Electron preload module does not expose contextBridge and ipcRenderer.');
    }
    return { ContextBridge: contextBridge, IpcRenderer: ipcRenderer };
}

function isRawContextBridge(value: RuntimeValue): value is RawElectronContextBridge {
    return typeof value === 'object' && value !== null && typeof Reflect.get(value, 'exposeInMainWorld') === 'function';
}

function isRawIpcRenderer(value: RuntimeValue): value is RawElectronIpcRenderer {
    return (
        typeof value === 'object' &&
        value !== null &&
        typeof Reflect.get(value, 'invoke') === 'function' &&
        typeof Reflect.get(value, 'on') === 'function' &&
        typeof Reflect.get(value, 'removeListener') === 'function'
    );
}

function createContextBridgeHost(raw: RawElectronContextBridge): ElectronContextBridgeHost {
    return {
        ExposeInMainWorld: (apiKey, api) => {
            raw.exposeInMainWorld(apiKey, api);
        },
    };
}

function createIpcRendererHost(raw: RawElectronIpcRenderer): ElectronIpcRendererHost {
    return {
        Invoke: (channel, payload) => raw.invoke(channel, payload),
        Send: () => {
            throw new DesktopSecurityError('Screen picker preload does not send fire-and-forget IPC.');
        },
        On: (channel, listener) => {
            const wrapped = (_event: object, payload?: JsonValue): void => {
                listener(payload);
            };
            raw.on(channel, wrapped);
            return () => {
                raw.removeListener(channel, wrapped);
            };
        },
    };
}

function resolvePickerFrameContext(): PreloadFrameContext {
    const locationRef = Reflect.get(window, 'location');
    const href = typeof locationRef === 'object' && locationRef !== null ? Reflect.get(locationRef, 'href') : '';
    const origin = typeof locationRef === 'object' && locationRef !== null ? Reflect.get(locationRef, 'origin') : '';
    const topRef = Reflect.get(window, 'top');
    return {
        Href: typeof href === 'string' ? href : '',
        Origin: typeof origin === 'string' ? origin : '',
        IsTopFrame: topRef === window,
    };
}

/** Binds `window.mjScreenPicker` when this script is the Electron renderer preload. */
export function BootstrapScreenPickerPreloadSync(frame?: PreloadFrameContext): ScreenPickerPreloadApi {
    const frameContext = frame ?? resolvePickerFrameContext();
    AssertScreenPickerFrame(frameContext);
    const electronModule = loadElectronPreloadModuleSync();
    return RegisterScreenPickerPreloadBridge({
        ContextBridge: createContextBridgeHost(electronModule.ContextBridge),
        IpcRenderer: createIpcRendererHost(electronModule.IpcRenderer),
        FrameContext: frameContext,
    });
}

if (isElectronRendererPreloadRuntime()) {
    try {
        BootstrapScreenPickerPreloadSync();
    } catch (err) {
        if (!(err instanceof DesktopSecurityError)) {
            console.error('[MJScreenPickerPreload] Failed to bootstrap screen picker preload:', err);
        }
    }
}
