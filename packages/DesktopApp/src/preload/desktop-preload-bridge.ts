/**
 * @fileoverview Frozen `contextBridge` preload surface and `#5257` opaque-origin iframe
 * sandbox isolation enforcement for `@memberjunction/desktop-app`.
 *
 * Exposes strictly typed, allowlisted IPC operations under `window.mjDesktopBridge` while
 * guaranteeing zero Node.js / raw `ipcRenderer` leakage and denying bridge exposure inside
 * opaque-origin (`sandbox="allow-scripts"`) ComponentSpec iframes.
 */

import {
    IsUpdateStateSnapshot,
    type JsonObject,
    type JsonValue,
    type RuntimeValue,
    type UpdateStateSnapshot,
    type WidgetOpenRecordRequest,
} from '@memberjunction/interactive-component-types';
import type {
    DesktopPlatform,
    ElectronContextBridgeHost,
    ElectronIpcRendererHost,
    ElectronWebPreferences,
} from '../contracts/electron-host.js';

/** Global window property name exposed by the Electron preload script. */
export const DESKTOP_BRIDGE_GLOBAL_KEY = 'mjDesktopBridge' as const;

/** Semantic version of the frozen preload bridge surface. */
export const DESKTOP_BRIDGE_VERSION = '1.0.0' as const;

/** Required `#5257` iframe `sandbox` attribute token for untrusted ComponentSpec frames. */
export const COMPONENT_SANDBOX_ATTRIBUTE = 'allow-scripts' as const;

/** Privilege-widening sandbox tokens that must never appear on ComponentSpec iframes. */
export const FORBIDDEN_COMPONENT_SANDBOX_TOKENS: readonly string[] = [
    'allow-same-origin',
    'allow-top-navigation',
    'allow-top-navigation-by-user-activation',
    'allow-top-navigation-to-custom-protocols',
    'allow-forms',
    'allow-popups',
    'allow-popups-to-escape-sandbox',
    'allow-modals',
    'allow-pointer-lock',
    'allow-downloads',
    'allow-storage-access-by-user-activation',
];

/** Closed allowlist of IPC channels permitted across the Electron preload boundary. */
export const DESKTOP_IPC_CHANNELS = Object.freeze({
    AuthGetSession: 'mj:auth:get-session',
    AuthSaveSession: 'mj:auth:save-session',
    AuthClearSession: 'mj:auth:clear-session',
    AuthHasSession: 'mj:auth:has-session',
    UpdateGetSnapshot: 'mj:update:get-snapshot',
    UpdateCheck: 'mj:update:check',
    UpdateApply: 'mj:update:apply',
    UpdateStateChanged: 'mj:update:state-changed',
    NotifyShow: 'mj:notify:show',
    NotifySetBadge: 'mj:notify:set-badge',
    NotifyActionClicked: 'mj:notify:action-clicked',
    DeepLinkOpenExternal: 'mj:deeplink:open-external',
    DeepLinkReceived: 'mj:deeplink:received',
    ShellNavigate: 'mj:shell:navigate',
    ShellTearOffDashboard: 'mj:shell:tear-off-dashboard',
    ShellRecordOpenRequested: 'mj:shell:record-open-requested',
    WidgetPinDesktop: 'mj:widget:pin-desktop',
    WidgetUnpinDesktop: 'mj:widget:unpin-desktop',
    WidgetEmitIntent: 'mj:widget:emit-intent',
    NotetakerGetState: 'mj:notetaker:get-state',
    NotetakerToggleScratchpadHud: 'mj:notetaker:toggle-scratchpad-hud',
    NotetakerAddScratchpadAnchor: 'mj:notetaker:add-scratchpad-anchor',
    NotetakerStopCapture: 'mj:notetaker:stop-capture',
    NotetakerStateChanged: 'mj:notetaker:state-changed',
} as const);

/** Union of all valid desktop IPC channel identifiers. */
export type DesktopIpcChannel = (typeof DESKTOP_IPC_CHANNELS)[keyof typeof DESKTOP_IPC_CHANNELS];

const ALLOWED_CHANNEL_SET: ReadonlySet<string> = new Set(Object.values(DESKTOP_IPC_CHANNELS));
/** Explicit allowlist of trusted desktop shell origins permitted to receive `window.mjDesktopBridge`. */
export const ALLOWED_SHELL_ORIGINS: ReadonlySet<string> = new Set(['app://mj-shell', 'app://mj-libs']);
const FORBIDDEN_SANDBOX_TOKEN_SET: ReadonlySet<string> = new Set(FORBIDDEN_COMPONENT_SANDBOX_TOKENS);

/** Error thrown when an untrusted frame, disallowed IPC channel, or unsafe sandbox config is detected. */
export class DesktopSecurityError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'DesktopSecurityError';
    }
}

/** Frame security context inspected prior to exposing {@link DesktopPreloadBridgeApi}. */
export interface PreloadFrameContext {
    readonly Origin: string;
    readonly IsTopFrame: boolean;
    readonly Href: string;
}

/** Auth keychain bridge namespace exposed on `window.mjDesktopBridge.Auth`. */
export interface DesktopPreloadAuthBridge {
    GetSession(): Promise<JsonObject | null>;
    SaveSession(sessionPayload: JsonObject): Promise<void>;
    ClearSession(): Promise<void>;
    HasSession(): Promise<boolean>;
}

/** Update host bridge namespace exposed on `window.mjDesktopBridge.Updates`. */
export interface DesktopPreloadUpdatesBridge {
    GetSnapshot(): Promise<UpdateStateSnapshot>;
    CheckForUpdates(): Promise<UpdateStateSnapshot>;
    ApplyUpdate(): Promise<void>;
    Subscribe(listener: (snapshot: UpdateStateSnapshot) => void): () => void;
}

/** Notification bridge namespace exposed on `window.mjDesktopBridge.Notifications`. */
export interface DesktopPreloadNotificationsBridge {
    Show(payload: JsonObject): Promise<void>;
    SetBadgeCount(count: number): Promise<void>;
    OnActionClicked(listener: (payload: JsonValue | undefined) => void): () => void;
}

/** Deep-link bridge namespace exposed on `window.mjDesktopBridge.DeepLinks`. */
export interface DesktopPreloadDeepLinksBridge {
    OpenExternal(url: string): Promise<boolean>;
    Subscribe(listener: (url: string) => void): () => void;
}

/** Shell navigation, tear-off, and widget intent bridge exposed on `window.mjDesktopBridge.Shell`. */
export interface DesktopPreloadShellBridge {
    Navigate(route: 'chat' | 'dashboards' | 'explorer', params?: JsonObject): Promise<void>;
    TearOffDashboard(dashboardId: string): Promise<void>;
    OpenRecord(request: WidgetOpenRecordRequest): Promise<void>;
    PinDesktopWidget(placementPayload: JsonObject): Promise<void>;
    UnpinDesktopWidget(placementId: string): Promise<void>;
    EmitWidgetIntent(intentName: string, payload: JsonObject): Promise<void>;
}

/** Frozen, context-isolated bridge API exposed to trusted desktop shell renderers. */
export interface DesktopPreloadBridgeApi {
    readonly Platform: DesktopPlatform;
    readonly BridgeVersion: typeof DESKTOP_BRIDGE_VERSION;
    readonly AllowedChannels: readonly DesktopIpcChannel[];
    readonly Auth: Readonly<DesktopPreloadAuthBridge>;
    readonly Updates: Readonly<DesktopPreloadUpdatesBridge>;
    readonly Notifications: Readonly<DesktopPreloadNotificationsBridge>;
    readonly DeepLinks: Readonly<DesktopPreloadDeepLinksBridge>;
    readonly Shell: Readonly<DesktopPreloadShellBridge>;
}

/** Options configuring a `#5257` opaque-origin ComponentSpec sandbox iframe in DesktopApp. */
export interface DesktopIframeSandboxOptions {
    readonly RequestedSandboxTokens?: readonly string[];
    readonly AssetBaseUrl?: string;
    readonly ScriptNonce?: string;
    readonly AllowInlineStyles?: boolean;
}

/** Immutable `#5257` ComponentSpec iframe configuration verified against Desktop security policy. */
export interface DesktopIframeSandboxConfig {
    readonly SandboxAttribute: typeof COMPONENT_SANDBOX_ATTRIBUTE;
    readonly ContentSecurityPolicy: string;
    readonly BridgeExposed: false;
    readonly NodeIntegration: false;
    readonly AllowSameOrigin: false;
    readonly AllowTopNavigation: false;
    readonly AllowNetworkEgress: false;
}

/** Validates that `channel` is an exact member of {@link DESKTOP_IPC_CHANNELS}. */
export function ValidateIpcChannel(channel: string): DesktopIpcChannel {
    if (!ALLOWED_CHANNEL_SET.has(channel)) {
        throw new DesktopSecurityError(`Unauthorized IPC channel "${channel}" rejected by preload bridge.`);
    }
    return channel as DesktopIpcChannel;
}

/**
 * Returns hardened Electron `webPreferences` guaranteeing `contextIsolation: true`,
 * `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`, and `allowRunningInsecureContent: false`.
 */
export function BuildPreloadWebPreferences(preloadScriptPath?: string): ElectronWebPreferences {
    return Object.freeze({
        ContextIsolation: true as const,
        NodeIntegration: false as const,
        Sandbox: true as const,
        WebSecurity: true as const,
        AllowRunningInsecureContent: false as const,
        ...(preloadScriptPath ? { Preload: preloadScriptPath } : {}),
    });
}

/**
 * Asserts that a renderer frame is a trusted top-level shell frame rather than an opaque-origin
 * (`origin === 'null'`) ComponentSpec iframe or external web page.
 * Fails closed when `frame` is missing and restricts trusted origins to {@link ALLOWED_SHELL_ORIGINS}.
 */
export function AssertTrustedShellFrame(frame: PreloadFrameContext | null | undefined): void {
    if (!frame || typeof frame !== 'object') {
        throw new DesktopSecurityError('Missing frame security context; desktop preload bridge access denied.');
    }
    if (!frame.IsTopFrame) {
        throw new DesktopSecurityError('Desktop preload bridge cannot be exposed to nested/iframe documents.');
    }
    const normalizedOrigin = typeof frame.Origin === 'string' ? frame.Origin.trim().toLowerCase() : '';
    if (!normalizedOrigin || normalizedOrigin === 'null') {
        throw new DesktopSecurityError('Opaque origin ("null") frame is strictly denied desktop preload bridge access.');
    }
    if (!ALLOWED_SHELL_ORIGINS.has(normalizedOrigin)) {
        throw new DesktopSecurityError(
            `Untrusted origin "${frame.Origin}" denied access to desktop preload bridge.`
        );
    }
}

/**
 * Builds and validates a `#5257` opaque-origin ComponentSpec iframe configuration ensuring
 * `sandbox="allow-scripts"` only, zero bridge exposure, zero Node integration, and offline `app://` CSP.
 */
export function BuildDesktopComponentIframeConfig(
    options: DesktopIframeSandboxOptions = {}
): DesktopIframeSandboxConfig {
    const requested = options.RequestedSandboxTokens ?? [COMPONENT_SANDBOX_ATTRIBUTE];
    if (requested.length === 0) {
        throw new DesktopSecurityError('Sandbox attribute tokens must include "allow-scripts".');
    }
    for (const rawToken of requested) {
        const token = rawToken.trim().toLowerCase();
        if (FORBIDDEN_SANDBOX_TOKEN_SET.has(token)) {
            throw new DesktopSecurityError(
                `Forbidden sandbox token "${token}" breaks #5257 opaque-origin isolation.`
            );
        }
        if (token !== COMPONENT_SANDBOX_ATTRIBUTE) {
            throw new DesktopSecurityError(
                `Unsupported sandbox token "${rawToken}"; only "${COMPONENT_SANDBOX_ATTRIBUTE}" is allowed.`
            );
        }
    }

    const assetOrigin = normalizeSandboxOrigin(options.AssetBaseUrl ?? 'app://mj-libs');
    const scriptParts: string[] = [];
    if (options.ScriptNonce) {
        if (!/^[A-Za-z0-9+/=_-]+$/.test(options.ScriptNonce)) {
            throw new DesktopSecurityError('Invalid CSP ScriptNonce format.');
        }
        scriptParts.push(`'nonce-${options.ScriptNonce}'`);
    }
    scriptParts.push(assetOrigin);

    const styleParts: string[] = [];
    if (options.AllowInlineStyles === true) {
        styleParts.push("'unsafe-inline'");
    }
    styleParts.push(assetOrigin);

    const csp = [
        "default-src 'none'",
        "connect-src 'none'",
        "frame-src 'none'",
        "form-action 'none'",
        "base-uri 'none'",
        "object-src 'none'",
        `script-src ${scriptParts.join(' ')}`,
        `style-src ${styleParts.join(' ')}`,
    ].join('; ');

    return Object.freeze({
        SandboxAttribute: COMPONENT_SANDBOX_ATTRIBUTE,
        ContentSecurityPolicy: csp,
        BridgeExposed: false as const,
        NodeIntegration: false as const,
        AllowSameOrigin: false as const,
        AllowTopNavigation: false as const,
        AllowNetworkEgress: false as const,
    });
}

/**
 * Constructs a deeply frozen {@link DesktopPreloadBridgeApi} bound strictly to allowlisted
 * IPC channels over the supplied `ipcRenderer` host (never exposing raw `ipcRenderer` or Node).
 */
export function CreateFrozenDesktopPreloadBridge(
    ipcRenderer: ElectronIpcRendererHost,
    platform: DesktopPlatform
): DesktopPreloadBridgeApi {
    const allowedChannels = Object.freeze(Object.values(DESKTOP_IPC_CHANNELS));

    const authBridge = Object.freeze<DesktopPreloadAuthBridge>({
        GetSession: async () => {
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.AuthGetSession);
            return isPlainJsonObject(res) ? res : null;
        },
        SaveSession: async (sessionPayload: JsonObject) => {
            await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.AuthSaveSession, sessionPayload);
        },
        ClearSession: async () => {
            await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.AuthClearSession);
        },
        HasSession: async () => {
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.AuthHasSession);
            return res === true;
        },
    });

    const updatesBridge = Object.freeze<DesktopPreloadUpdatesBridge>({
        GetSnapshot: async () => {
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.UpdateGetSnapshot);
            return expectSnapshot(res);
        },
        CheckForUpdates: async () => {
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.UpdateCheck);
            return expectSnapshot(res);
        },
        ApplyUpdate: async () => {
            await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.UpdateApply);
        },
        Subscribe: (listener: (snapshot: UpdateStateSnapshot) => void) =>
            subscribeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.UpdateStateChanged, (payload) => {
                if (isPlainJsonObject(payload)) {
                    listener(expectSnapshot(payload));
                }
            }),
    });

    const notificationsBridge = Object.freeze<DesktopPreloadNotificationsBridge>({
        Show: async (payload: JsonObject) => {
            await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.NotifyShow, payload);
        },
        SetBadgeCount: async (count: number) => {
            await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.NotifySetBadge, Math.max(0, Math.floor(count)));
        },
        OnActionClicked: (listener: (payload: JsonValue | undefined) => void) =>
            subscribeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.NotifyActionClicked, listener),
    });

    const deepLinksBridge = Object.freeze<DesktopPreloadDeepLinksBridge>({
        OpenExternal: async (url: string) => {
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.DeepLinkOpenExternal, url);
            return res === true;
        },
        Subscribe: (listener: (url: string) => void) =>
            subscribeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.DeepLinkReceived, (payload) => {
                if (typeof payload === 'string') {
                    listener(payload);
                }
            }),
    });

    const shellBridge = Object.freeze<DesktopPreloadShellBridge>({
        Navigate: async (route, params) => {
            const payload: JsonObject = params ? { Route: route, Params: params } : { Route: route };
            await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.ShellNavigate, payload);
        },
        TearOffDashboard: async (dashboardId: string) => {
            await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.ShellTearOffDashboard, dashboardId);
        },
        OpenRecord: async (request: WidgetOpenRecordRequest) => {
            await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.ShellRecordOpenRequested, serializeRecordRequest(request));
        },
        PinDesktopWidget: async (placementPayload: JsonObject) => {
            await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.WidgetPinDesktop, placementPayload);
        },
        UnpinDesktopWidget: async (placementId: string) => {
            await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.WidgetUnpinDesktop, placementId);
        },
        EmitWidgetIntent: async (intentName: string, payload: JsonObject) => {
            await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.WidgetEmitIntent, {
                IntentName: intentName,
                Payload: payload,
            });
        },
    });

    return Object.freeze<DesktopPreloadBridgeApi>({
        Platform: platform,
        BridgeVersion: DESKTOP_BRIDGE_VERSION,
        AllowedChannels: allowedChannels,
        Auth: authBridge,
        Updates: updatesBridge,
        Notifications: notificationsBridge,
        DeepLinks: deepLinksBridge,
        Shell: shellBridge,
    });
}

/**
 * Verifies frame origin trust unconditionally (rejecting missing contexts, external origins,
 * and opaque-origin iframes) and exposes the deeply frozen {@link DesktopPreloadBridgeApi}
 * via `contextBridge.exposeInMainWorld('mjDesktopBridge', ...)`.
 */
export function RegisterDesktopPreloadBridge(params: {
    readonly ContextBridge: ElectronContextBridgeHost;
    readonly IpcRenderer: ElectronIpcRendererHost;
    readonly Platform: DesktopPlatform;
    readonly FrameContext: PreloadFrameContext;
}): DesktopPreloadBridgeApi {
    AssertTrustedShellFrame(params.FrameContext);
    const bridge = CreateFrozenDesktopPreloadBridge(params.IpcRenderer, params.Platform);
    params.ContextBridge.ExposeInMainWorld(DESKTOP_BRIDGE_GLOBAL_KEY, bridge);
    return bridge;
}

async function invokeAllowed(
    ipcRenderer: ElectronIpcRendererHost,
    channel: DesktopIpcChannel,
    payload?: JsonValue
): Promise<JsonValue | undefined> {
    const validated = ValidateIpcChannel(channel);
    const result = await ipcRenderer.Invoke(validated, payload);
    return result === undefined ? undefined : result;
}

function subscribeAllowed(
    ipcRenderer: ElectronIpcRendererHost,
    channel: DesktopIpcChannel,
    listener: (payload: JsonValue | undefined) => void
): () => void {
    const validated = ValidateIpcChannel(channel);
    const unsub = ipcRenderer.On(validated, listener);
    let active = true;
    return () => {
        if (!active) {
            return;
        }
        active = false;
        unsub();
    };
}

function normalizeSandboxOrigin(rawUrl: string): string {
    let parsed: URL;
    try {
        parsed = new URL(rawUrl.trim());
    } catch {
        throw new DesktopSecurityError(`Invalid sandbox asset origin "${rawUrl}".`);
    }
    if (parsed.protocol !== 'app:' && parsed.protocol !== 'https:') {
        throw new DesktopSecurityError(
            `Disallowed sandbox asset protocol "${parsed.protocol}"; expected app:// or https://.`
        );
    }
    return `${parsed.protocol}//${parsed.host.toLowerCase()}`;
}

function serializeRecordRequest(request: WidgetOpenRecordRequest): JsonObject {
    let primaryKeyJson: JsonValue;
    if (Array.isArray(request.primaryKey)) {
        primaryKeyJson = request.primaryKey.map((item) => ({
            fieldName: item.fieldName,
            value: item.value,
        }));
    } else {
        const recordObj: JsonObject = {};
        for (const [key, val] of Object.entries(request.primaryKey)) {
            recordObj[key] = val;
        }
        primaryKeyJson = recordObj;
    }
    const serialized: JsonObject = {
        entityName: request.entityName,
        primaryKey: primaryKeyJson,
    };
    if (request.openMode !== undefined) {
        serialized.openMode = request.openMode;
    }
    return serialized;
}

function isPlainJsonObject(value: RuntimeValue): value is JsonObject {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function expectSnapshot(value: RuntimeValue): UpdateStateSnapshot {
    if (!IsUpdateStateSnapshot(value)) {
        throw new DesktopSecurityError('Expected valid UpdateStateSnapshot payload over IPC bridge.');
    }
    return value;
}
