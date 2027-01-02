/**
 * @fileoverview Frozen `contextBridge` preload surface and `#5257` opaque-origin iframe
 * sandbox isolation enforcement for `@memberjunction/desktop-app`.
 *
 * Exposes strictly typed, allowlisted IPC operations under `window.mjDesktopBridge` while
 * guaranteeing zero Node.js / raw `ipcRenderer` leakage and denying bridge exposure inside
 * opaque-origin (`sandbox="allow-scripts"`) ComponentSpec iframes.
 */

import type {
    JsonObject,
    JsonValue,
    RuntimeValue,
    UpdateErrorCode,
    UpdateErrorDescriptor,
    UpdatePlatform,
    UpdateStateSnapshot,
    UpdateStatus,
    WidgetOpenRecordRequest,
} from '@memberjunction/interactive-component-types';
import type {
    DesktopCaptureSourceDescriptor,
    DesktopMediaAccessStatus,
    DesktopMediaPermissionKind,
    DesktopPlatform,
    DesktopSystemPreferencesPane,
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
    AuthStartPkceLogin: 'mj:auth:start-pkce-login',
    AuthSessionChanged: 'mj:auth:session-changed',
    UpdateGetSnapshot: 'mj:update:get-snapshot',
    UpdateCheck: 'mj:update:check',
    UpdateApply: 'mj:update:apply',
    UpdateStateChanged: 'mj:update:state-changed',
    NotifyShow: 'mj:notify:show',
    NotifySetBadge: 'mj:notify:set-badge',
    NotifyOpenOSSettings: 'mj:notify:open-os-settings',
    NotifyGetResidentSettings: 'mj:notify:get-resident-settings',
    NotifySetResidentSettings: 'mj:notify:set-resident-settings',
    NotifyActionClicked: 'mj:notify:action-clicked',
    DeepLinkOpenExternal: 'mj:deeplink:open-external',
    DeepLinkReceived: 'mj:deeplink:received',
    ShellNavigate: 'mj:shell:navigate',
    ShellNavigateEvent: 'mj:shell:navigate-event',
    ShellTearOffDashboard: 'mj:shell:tear-off-dashboard',
    ShellRecordOpenRequested: 'mj:shell:record-open-requested',
    ShellHandshake: 'mj:shell:handshake',
    ShellTearOffUrl: 'mj:shell:tear-off-url',
    ShellSetTitleBarOverlayTheme: 'mj:shell:set-titlebar-overlay-theme',
    ShellSwitchWorkspace: 'mj:shell:switch-workspace',
    ShellConnectWorkspace: 'mj:shell:connect-workspace',
    ShellManageWorkspaces: 'mj:shell:manage-workspaces',
    ShellListWorkspaces: 'mj:shell:list-workspaces',
    ShellRemoveWorkspace: 'mj:shell:remove-workspace',
    ShellMenuAction: 'mj:shell:menu-action',
    WindowMinimize: 'mj:window:minimize',
    WindowToggleMaximize: 'mj:window:toggle-maximize',
    WindowClose: 'mj:window:close',
    WindowGetState: 'mj:window:get-state',
    WindowOpenNew: 'mj:window:open-new',
    WidgetPinDesktop: 'mj:widget:pin-desktop',
    WidgetUnpinDesktop: 'mj:widget:unpin-desktop',
    WidgetEmitIntent: 'mj:widget:emit-intent',
    NotetakerGetState: 'mj:notetaker:get-state',
    NotetakerToggleScratchpadHud: 'mj:notetaker:toggle-scratchpad-hud',
    NotetakerAddScratchpadAnchor: 'mj:notetaker:add-scratchpad-anchor',
    NotetakerStopCapture: 'mj:notetaker:stop-capture',
    NotetakerStateChanged: 'mj:notetaker:state-changed',
    MediaGetPermissionStatus: 'mj:media:get-permission-status',
    MediaGetAllPermissions: 'mj:media:get-all-permissions',
    MediaAskPermission: 'mj:media:ask-permission',
    MediaOpenSystemPreferences: 'mj:media:open-system-preferences',
    MediaListDisplaySources: 'mj:media:list-display-sources',
    MediaSelectDisplaySource: 'mj:media:select-display-source',
    MediaCancelDisplaySelection: 'mj:media:cancel-display-selection',
    MediaDisplayPickerRequested: 'mj:media:display-picker-requested',
    MediaDisplayPickerDismissed: 'mj:media:display-picker-dismissed',
    CompanionToggleQuickSummon: 'mj:companion:toggle-quick-summon',
    CompanionHideQuickSummon: 'mj:companion:hide-quick-summon',
    CompanionSubmitQuickSummon: 'mj:companion:submit-quick-summon',
    CompanionStartVoiceCall: 'mj:companion:start-voice-call',
    CompanionGetState: 'mj:companion:get-state',
    CompanionUpdateSummary: 'mj:companion:update-summary',
    CompanionShowMiniBar: 'mj:companion:show-minibar',
    CompanionHideMiniBar: 'mj:companion:hide-minibar',
    CompanionUpdateMiniBarState: 'mj:companion:update-minibar-state',
    CompanionMiniBarAction: 'mj:companion:minibar-action',
    CompanionMiniBarStateChanged: 'mj:companion:minibar-state-changed',
    CompanionMiniBarActionEvent: 'mj:companion:minibar-action-event',
    CompanionQuickSummonEvent: 'mj:companion:quick-summon-event',
    CompanionStateChanged: 'mj:companion:state-changed',
    CompanionMarkNotificationRead: 'mj:companion:mark-notification-read',
    CompanionNotificationActionEvent: 'mj:companion:notification-action',
    CompanionQuitApp: 'mj:companion:quit-app',
    ControlGetState: 'mj:control:get-state',
    ControlRequestLease: 'mj:control:request-lease',
    ControlRespondConsent: 'mj:control:respond-consent',
    ControlPause: 'mj:control:pause',
    ControlResume: 'mj:control:resume',
    ControlStop: 'mj:control:stop',
    ControlCheckAccessibility: 'mj:control:check-accessibility',
    ControlRequestAccessibility: 'mj:control:request-accessibility',
    ControlGetAuditLog: 'mj:control:get-audit-log',
    ControlFlushAuditBuffer: 'mj:control:flush-audit-buffer',
    ControlExecuteAction: 'mj:control:execute-action',
    ControlSetScreenShareState: 'mj:control:set-screen-share-state',
    ControlStateChanged: 'mj:control:state-changed',
    ControlConsentRequested: 'mj:control:consent-requested',
    ControlAuditEntryEmitted: 'mj:control:audit-entry-emitted',
} as const);

/** Union of all valid desktop IPC channel identifiers. */
export type DesktopIpcChannel = (typeof DESKTOP_IPC_CHANNELS)[keyof typeof DESKTOP_IPC_CHANNELS];

const ALLOWED_CHANNEL_SET: ReadonlySet<string> = new Set(Object.values(DESKTOP_IPC_CHANNELS));
/**
 * Explicit baseline allowlist of trusted desktop shell origins permitted to receive `window.mjDesktopBridge`.
 * Static library origin `app://mj-libs` is deliberately excluded so it never receives IPC bridge access.
 */
export const ALLOWED_SHELL_ORIGINS: ReadonlySet<string> = new Set(['app://mj-shell']);
/** Command-line argument prefix used by main process `additionalArguments` to pass validated origins to preload. */
export const PRELOAD_ALLOWED_ORIGINS_ARG_PREFIX = '--mj-allowed-origins=' as const;
/** Command-line argument prefix passing the hardened dev-auth eligibility flag from main to preload. */
export const PRELOAD_ALLOW_DEV_AUTH_ARG_PREFIX = '--mj-allow-dev-auth=' as const;
const FORBIDDEN_SANDBOX_TOKEN_SET: ReadonlySet<string> = new Set(FORBIDDEN_COMPONENT_SANDBOX_TOKENS);

/**
 * Determines whether local development auth (Local Dev Sign In & Direct Bearer Token)
 * may be surfaced in the desktop connect screen: allowed ONLY for unpackaged dev runs or
 * when `MJ_DESKTOP_ALLOW_DEV_AUTH=1` is explicitly set.
 */
export function ShouldAllowDesktopDevAuth(
    isPackaged: boolean,
    env: Readonly<Record<string, string | undefined>> = typeof process !== 'undefined' ? process.env : {}
): boolean {
    return !isPackaged || env['MJ_DESKTOP_ALLOW_DEV_AUTH'] === '1';
}

/**
 * Parses the `--mj-allow-dev-auth=1|0` preload flag supplied by the Electron main process.
 * Fails closed (`false`) unless explicitly enabled (`1`).
 */
export function ParsePreloadAllowDevAuth(argv: readonly string[]): boolean {
    for (let i = argv.length - 1; i >= 0; i--) {
        const arg = argv[i];
        if (typeof arg !== 'string' || !arg.startsWith(PRELOAD_ALLOW_DEV_AUTH_ARG_PREFIX)) {
            continue;
        }
        const value = arg.slice(PRELOAD_ALLOW_DEV_AUTH_ARG_PREFIX.length).trim();
        return value === '1' || value.toLowerCase() === 'true';
    }
    return false;
}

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
    StartPkceLogin(requestPayload: JsonObject): Promise<boolean>;
    OnSessionChanged(listener: (event: JsonObject) => void): () => void;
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
    OpenOSSettings(): Promise<boolean>;
    GetResidentSettings(): Promise<JsonObject>;
    SetResidentSettings(patch: JsonObject): Promise<JsonObject>;
    OnActionClicked(listener: (payload: JsonValue | undefined) => void): () => void;
}

/** Deep-link bridge namespace exposed on `window.mjDesktopBridge.DeepLinks`. */
export interface DesktopPreloadDeepLinksBridge {
    OpenExternal(url: string): Promise<boolean>;
    Subscribe(listener: (url: string) => void): () => void;
}

/** Menu actions dispatched from native OS application menus to the connected MJ Explorer shell. */
export type DesktopShellMenuAction =
    | 'new-window'
    | 'close-tab'
    | 'reopen-tab'
    | 'omnibar'
    | 'back'
    | 'forward'
    | 'tear-off-active-tab'
    | 'switch-workspace'
    | 'manage-workspaces'
    | 'check-for-updates';

/** Theme colors and optional height applied to Windows/Linux native `titleBarOverlay` controls. */
export interface DesktopTitleBarOverlayTheme {
    readonly Color: string;
    readonly SymbolColor: string;
    readonly Height?: number;
}

/** Shell navigation, tear-off, window control, and widget intent bridge exposed on `window.mjDesktopBridge.Shell`. */
export interface DesktopPreloadShellBridge {
    Navigate(route: 'chat' | 'dashboards' | 'explorer', params?: JsonObject): Promise<void>;
    TearOffDashboard(dashboardId: string): Promise<void>;
    OpenRecord(request: WidgetOpenRecordRequest): Promise<void>;
    PinDesktopWidget(placementPayload: JsonObject): Promise<void>;
    UnpinDesktopWidget(placementId: string): Promise<void>;
    EmitWidgetIntent(intentName: string, payload: JsonObject): Promise<void>;
    OnNavigate(listener: (payload: JsonObject) => void): () => void;
    MinimizeWindow(): Promise<void>;
    ToggleMaximizeWindow(): Promise<boolean>;
    CloseWindow(): Promise<void>;
    GetWindowState(): Promise<JsonObject>;
    OpenNewWindow(): Promise<void>;
    Handshake(info?: JsonObject): Promise<JsonObject>;
    TearOffUrl(relativePath: string, title?: string): Promise<boolean>;
    SetTitleBarOverlayTheme(theme: DesktopTitleBarOverlayTheme): Promise<boolean>;
    SwitchWorkspace(workspaceId?: string): Promise<boolean>;
    ConnectWorkspace(url: string): Promise<JsonObject>;
    ManageWorkspaces(): Promise<boolean>;
    ListWorkspaces(): Promise<readonly JsonObject[]>;
    RemoveWorkspace(workspaceId: string): Promise<boolean>;
    OnMenuAction(listener: (action: DesktopShellMenuAction) => void): () => void;
}

/** Media permission & `desktopCapturer` display picker bridge exposed on `window.mjDesktopBridge.Media`. */
export interface DesktopPreloadMediaBridge {
    GetPermissionStatus(kind: DesktopMediaPermissionKind): Promise<DesktopMediaAccessStatus>;
    GetAllPermissions(): Promise<JsonObject>;
    AskForMediaAccess(kind: 'microphone' | 'camera'): Promise<boolean>;
    OpenSystemPreferences(pane: DesktopSystemPreferencesPane): Promise<boolean>;
    ListDisplaySources(): Promise<readonly DesktopCaptureSourceDescriptor[]>;
    SelectDisplaySource(requestId: string, sourceId: string, includeAudio?: boolean): Promise<boolean>;
    CancelDisplaySelection(requestId: string): Promise<boolean>;
    OnDisplayPickerRequested(listener: (payload: JsonObject) => void): () => void;
    OnDisplayPickerDismissed(listener: (payload: JsonObject) => void): () => void;
}

/** Companion overlays (Quick Summon, Tray Popover, Floating Realtime Mini-Bar) bridge exposed on `window.mjDesktopBridge.Companion`. */
export interface DesktopPreloadCompanionBridge {
    ToggleQuickSummon(voiceSessionActive?: boolean): Promise<boolean>;
    HideQuickSummon(): Promise<void>;
    SubmitQuickSummon(payload: JsonObject): Promise<void>;
    StartVoiceCall(payload?: JsonObject): Promise<void>;
    GetState(): Promise<JsonObject>;
    UpdateSummary(payload: JsonObject): Promise<JsonObject>;
    ShowMiniBar(initialState?: JsonObject): Promise<JsonObject>;
    HideMiniBar(): Promise<void>;
    UpdateMiniBarState(patch: JsonObject): Promise<JsonObject>;
    SendMiniBarAction(action: string): Promise<JsonObject>;
    MarkNotificationRead(notificationId: string): Promise<boolean>;
    QuitApp(): Promise<void>;
    OnMiniBarStateChanged(listener: (payload: JsonObject) => void): () => void;
    OnMiniBarAction(listener: (action: string) => void): () => void;
    OnQuickSummon(listener: (payload: JsonObject) => void): () => void;
    OnCompanionStateChanged(listener: (payload: JsonObject) => void): () => void;
    OnNotificationAction(listener: (payload: JsonObject) => void): () => void;
}

/** Opt-in OS desktop control bridge exposed on `window.mjDesktopBridge.Control` (ADR-6). */
export interface DesktopPreloadControlBridge {
    GetState(): Promise<JsonObject>;
    RequestLease(payload: JsonObject): Promise<JsonObject>;
    RespondConsent(payload: JsonObject): Promise<JsonObject | null>;
    Pause(reason?: string): Promise<JsonObject>;
    Resume(): Promise<JsonObject>;
    Stop(reason?: string): Promise<JsonObject>;
    CheckAccessibility(): Promise<boolean>;
    RequestAccessibility(): Promise<boolean>;
    GetAuditLog(): Promise<readonly JsonObject[]>;
    FlushAuditBuffer(): Promise<number>;
    ExecuteAction(payload: JsonObject): Promise<JsonObject>;
    SetScreenShareState(active: boolean): Promise<JsonObject>;
    OnStateChanged(listener: (payload: JsonObject) => void): () => void;
    OnConsentRequested(listener: (payload: JsonObject) => void): () => void;
    OnAuditEntryEmitted(listener: (payload: JsonObject) => void): () => void;
}

/** Notetaker capture & Floating Scratchpad HUD bridge exposed on `window.mjDesktopBridge.Notetaker`. */
export interface DesktopPreloadNotetakerBridge {
    GetState(): Promise<JsonObject>;
    ToggleScratchpadHud(): Promise<boolean>;
    AddScratchpadAnchor(noteLine: string): Promise<JsonObject>;
    StopCapture(): Promise<JsonObject>;
    OnStateChanged(listener: (snapshot: JsonObject) => void): () => void;
}

/** Frozen, context-isolated bridge API exposed to trusted desktop shell renderers. */
export interface DesktopPreloadBridgeApi {
    readonly Platform: DesktopPlatform;
    readonly BridgeVersion: typeof DESKTOP_BRIDGE_VERSION;
    /** `true` only for unpackaged dev runs or when `MJ_DESKTOP_ALLOW_DEV_AUTH=1` is set. */
    readonly AllowDevAuth: boolean;
    readonly AllowedChannels: readonly DesktopIpcChannel[];
    readonly Auth: Readonly<DesktopPreloadAuthBridge>;
    readonly Updates: Readonly<DesktopPreloadUpdatesBridge>;
    readonly Notifications: Readonly<DesktopPreloadNotificationsBridge>;
    readonly DeepLinks: Readonly<DesktopPreloadDeepLinksBridge>;
    readonly Shell: Readonly<DesktopPreloadShellBridge>;
    readonly Media: Readonly<DesktopPreloadMediaBridge>;
    readonly Companion: Readonly<DesktopPreloadCompanionBridge>;
    readonly Control: Readonly<DesktopPreloadControlBridge>;
    readonly Notetaker: Readonly<DesktopPreloadNotetakerBridge>;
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

const TEAR_OFF_CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;
const TEAR_OFF_SCHEME_BEFORE_SLASH_PATTERN = /^[^/]*:/;
const TEAR_OFF_VALIDATION_ORIGIN = 'https://mj-tearoff-origin.invalid';

/**
 * Validates that a tear-off target is a safe, same-origin relative path starting with a single `/`.
 * Rejects protocol-relative `//`, backslashes, control characters, `..` / `%2e` traversal,
 * and embedded or leading URL schemes (`javascript:`, `http://`, `https://`, `mj://`, or any scheme before `/`).
 */
export function ValidateTearOffRelativePath(relativePath: string): string {
    if (typeof relativePath !== 'string' || TEAR_OFF_CONTROL_CHAR_PATTERN.test(relativePath)) {
        throw new DesktopSecurityError('Tear-off relative path must be a string without control characters.');
    }
    const trimmed = relativePath.trim();
    if (!trimmed) {
        throw new DesktopSecurityError('Tear-off relative path must not be empty.');
    }
    if (TEAR_OFF_SCHEME_BEFORE_SLASH_PATTERN.test(trimmed)) {
        throw new DesktopSecurityError(`Tear-off relative path must not include a URL scheme: "${trimmed}".`);
    }
    if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) {
        throw new DesktopSecurityError(`Tear-off relative path must start with a single "/" without backslashes: "${trimmed}".`);
    }
    const lower = trimmed.toLowerCase();
    if (
        trimmed.includes('..') ||
        lower.includes('%2e') ||
        lower.includes('javascript:') ||
        lower.includes('http://') ||
        lower.includes('https://') ||
        lower.includes('mj://')
    ) {
        throw new DesktopSecurityError(`Disallowed sequence in tear-off relative path: "${trimmed}".`);
    }
    assertSameOriginRelativePath(trimmed);
    return trimmed;
}

function assertSameOriginRelativePath(relativePath: string): void {
    try {
        const parsed = new URL(relativePath, TEAR_OFF_VALIDATION_ORIGIN);
        if (parsed.origin !== TEAR_OFF_VALIDATION_ORIGIN) {
            throw new DesktopSecurityError(`Tear-off relative path escaped origin boundary: "${relativePath}".`);
        }
    } catch (err) {
        if (err instanceof DesktopSecurityError) {
            throw err;
        }
        throw new DesktopSecurityError(`Malformed tear-off relative path: "${relativePath}".`);
    }
}

/** Returns `true` when `parsed` is a loopback `http://` URL (`localhost`, `127.0.0.1`, or `[::1]`). */
export function IsLoopbackHttpUrl(parsed: URL): boolean {
    return (
        parsed.protocol === 'http:' &&
        (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]')
    );
}

/**
 * Normalizes and validates a shell URL or origin against the unified desktop origin policy
 * (`app://`, `https://`, or loopback `http://`). Fails closed with {@link DesktopSecurityError}.
 */
export function NormalizeShellOrigin(rawUrlOrOrigin: string): string {
    const trimmed = typeof rawUrlOrOrigin === 'string' ? rawUrlOrOrigin.trim() : '';
    if (!trimmed) {
        throw new DesktopSecurityError('Empty shell origin is disallowed.');
    }
    let parsed: URL;
    try {
        parsed = new URL(trimmed);
    } catch {
        throw new DesktopSecurityError(`Malformed shell origin "${rawUrlOrOrigin}".`);
    }
    if (parsed.protocol === 'app:') {
        const host = parsed.host.trim().toLowerCase();
        if (!host) {
            throw new DesktopSecurityError(`Missing host in app:// origin "${rawUrlOrOrigin}".`);
        }
        return `app://${host}`;
    }
    if (parsed.protocol === 'https:' || IsLoopbackHttpUrl(parsed)) {
        const origin = parsed.origin.trim().toLowerCase();
        if (!origin || origin === 'null') {
            throw new DesktopSecurityError(`Opaque origin "${rawUrlOrOrigin}" is disallowed.`);
        }
        return origin;
    }
    throw new DesktopSecurityError(
        `Disallowed shell origin protocol "${parsed.protocol}"; expected app://, https://, or loopback http://.`
    );
}

/**
 * Constructs the unified allowed shell origin set shared between `electron-main` and `electron-preload`.
 * Always includes {@link ALLOWED_SHELL_ORIGINS} plus the validated origin of `targetUrl` when provided.
 */
export function BuildAllowedShellOrigins(targetUrl?: string): ReadonlySet<string> {
    const origins = new Set<string>(ALLOWED_SHELL_ORIGINS);
    if (targetUrl !== undefined && targetUrl.trim().length > 0) {
        origins.add(NormalizeShellOrigin(targetUrl));
    }
    return origins;
}

/**
 * Serializes any validated extra origins beyond {@link ALLOWED_SHELL_ORIGINS} into Electron
 * `webPreferences.additionalArguments` flags for the sandboxed preload runtime.
 */
export function BuildPreloadAdditionalArguments(allowedOrigins: ReadonlySet<string>): readonly string[] {
    const extraOrigins: string[] = [];
    for (const candidate of allowedOrigins) {
        const normalized = NormalizeShellOrigin(candidate);
        if (!ALLOWED_SHELL_ORIGINS.has(normalized)) {
            extraOrigins.push(normalized);
        }
    }
    if (extraOrigins.length === 0) {
        return Object.freeze([]);
    }
    extraOrigins.sort();
    return Object.freeze([`${PRELOAD_ALLOWED_ORIGINS_ARG_PREFIX}${extraOrigins.join(',')}`]);
}

/**
 * Parses and re-validates allowed shell origins passed via Electron `additionalArguments`
 * (`--mj-allowed-origins=...`), always including {@link ALLOWED_SHELL_ORIGINS}.
 */
export function ParsePreloadAllowedOrigins(argv: readonly string[]): ReadonlySet<string> {
    const origins = new Set<string>(ALLOWED_SHELL_ORIGINS);
    for (const arg of argv) {
        if (typeof arg !== 'string' || !arg.startsWith(PRELOAD_ALLOWED_ORIGINS_ARG_PREFIX)) {
            continue;
        }
        const rawList = arg.slice(PRELOAD_ALLOWED_ORIGINS_ARG_PREFIX.length);
        const tokens = rawList.split(',').map((item) => item.trim()).filter(Boolean);
        for (const token of tokens) {
            origins.add(NormalizeShellOrigin(token));
        }
    }
    return origins;
}

/**
 * Returns hardened Electron `webPreferences` guaranteeing `contextIsolation: true`,
 * `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`, and `allowRunningInsecureContent: false`.
 */
export function BuildPreloadWebPreferences(
    preloadScriptPath?: string,
    additionalArguments?: readonly string[]
): ElectronWebPreferences {
    const frozenArgs =
        additionalArguments && additionalArguments.length > 0
            ? Object.freeze([...additionalArguments])
            : undefined;
    return Object.freeze({
        ContextIsolation: true as const,
        NodeIntegration: false as const,
        Sandbox: true as const,
        WebSecurity: true as const,
        AllowRunningInsecureContent: false as const,
        ...(preloadScriptPath ? { Preload: preloadScriptPath } : {}),
        ...(frozenArgs ? { AdditionalArguments: frozenArgs } : {}),
    });
}

/**
 * Asserts that a renderer frame is a trusted top-level shell frame rather than an opaque-origin
 * (`origin === 'null'`) ComponentSpec iframe or external web page.
 * Fails closed when `frame` is missing and restricts trusted origins to `allowedOrigins`
 * (defaulting to {@link ALLOWED_SHELL_ORIGINS}).
 */
export function AssertTrustedShellFrame(
    frame: PreloadFrameContext | null | undefined,
    allowedOrigins: ReadonlySet<string> = ALLOWED_SHELL_ORIGINS
): void {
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
    if (!allowedOrigins.has(normalizedOrigin)) {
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
    platform: DesktopPlatform,
    options: { readonly AllowDevAuth?: boolean } = {}
): DesktopPreloadBridgeApi {
    const allowedChannels = Object.freeze(Object.values(DESKTOP_IPC_CHANNELS));
    const allowDevAuth = options.AllowDevAuth === true;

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
        StartPkceLogin: async (requestPayload: JsonObject) => {
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.AuthStartPkceLogin, requestPayload);
            return res === true;
        },
        OnSessionChanged: (listener: (event: JsonObject) => void) =>
            subscribeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.AuthSessionChanged, (payload) => {
                if (isPlainJsonObject(payload)) {
                    listener(payload);
                }
            }),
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
        OpenOSSettings: async () => {
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.NotifyOpenOSSettings);
            return res === true;
        },
        GetResidentSettings: async () => {
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.NotifyGetResidentSettings);
            return isPlainJsonObject(res) ? res : {};
        },
        SetResidentSettings: async (patch: JsonObject) => {
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.NotifySetResidentSettings, patch);
            return isPlainJsonObject(res) ? res : {};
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

    const shellBridge = createFrozenShellBridge(ipcRenderer, platform);
    const mediaBridge = createFrozenMediaBridge(ipcRenderer, platform);
    const companionBridge = createFrozenCompanionBridge(ipcRenderer);
    const controlBridge = createFrozenControlBridge(ipcRenderer);
    const notetakerBridge = createFrozenNotetakerBridge(ipcRenderer);

    return Object.freeze<DesktopPreloadBridgeApi>({
        Platform: platform,
        BridgeVersion: DESKTOP_BRIDGE_VERSION,
        AllowDevAuth: allowDevAuth,
        AllowedChannels: allowedChannels,
        Auth: authBridge,
        Updates: updatesBridge,
        Notifications: notificationsBridge,
        DeepLinks: deepLinksBridge,
        Shell: shellBridge,
        Media: mediaBridge,
        Companion: companionBridge,
        Control: controlBridge,
        Notetaker: notetakerBridge,
    });
}

function createFrozenShellBridge(
    ipcRenderer: ElectronIpcRendererHost,
    platform: DesktopPlatform
): Readonly<DesktopPreloadShellBridge> {
    return Object.freeze<DesktopPreloadShellBridge>({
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
        OnNavigate: (listener: (payload: JsonObject) => void) =>
            subscribeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.ShellNavigateEvent, (payload) => {
                if (isPlainJsonObject(payload)) {
                    listener(payload);
                }
            }),
        MinimizeWindow: async () => {
            await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.WindowMinimize);
        },
        ToggleMaximizeWindow: async () => {
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.WindowToggleMaximize);
            return res === true;
        },
        CloseWindow: async () => {
            await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.WindowClose);
        },
        GetWindowState: async () => {
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.WindowGetState);
            return isPlainJsonObject(res)
                ? res
                : { IsMaximized: false, IsFullScreen: false, Platform: platform };
        },
        OpenNewWindow: async () => {
            await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.WindowOpenNew);
        },
        Handshake: async (info?: JsonObject) => {
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.ShellHandshake, info ?? {});
            return isPlainJsonObject(res) ? res : {};
        },
        TearOffUrl: async (relativePath: string, title?: string) => {
            const validatedPath = ValidateTearOffRelativePath(relativePath);
            const trimmedTitle = typeof title === 'string' && title.trim().length > 0 ? title.trim() : undefined;
            const payload: JsonObject = trimmedTitle
                ? { RelativePath: validatedPath, Title: trimmedTitle }
                : { RelativePath: validatedPath };
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.ShellTearOffUrl, payload);
            return res === true;
        },
        SetTitleBarOverlayTheme: async (theme: DesktopTitleBarOverlayTheme) => {
            const payload: JsonObject = {
                Color: theme.Color,
                SymbolColor: theme.SymbolColor,
                ...(typeof theme.Height === 'number' && Number.isFinite(theme.Height) ? { Height: theme.Height } : {}),
            };
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.ShellSetTitleBarOverlayTheme, payload);
            return res === true;
        },
        SwitchWorkspace: async (workspaceId?: string) => {
            const trimmedId = typeof workspaceId === 'string' && workspaceId.trim().length > 0 ? workspaceId.trim() : undefined;
            const payload: JsonObject = trimmedId ? { WorkspaceId: trimmedId } : {};
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.ShellSwitchWorkspace, payload);
            return res === true;
        },
        ConnectWorkspace: async (url: string) => {
            const trimmedUrl = typeof url === 'string' ? url.trim() : '';
            if (!trimmedUrl) {
                return { Success: false, Error: 'Workspace URL must be a non-empty string.' };
            }
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.ShellConnectWorkspace, {
                Url: trimmedUrl,
            });
            return isPlainJsonObject(res) ? res : { Success: false, Error: 'Workspace connection failed.' };
        },
        ManageWorkspaces: async () => {
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.ShellManageWorkspaces);
            return res === true;
        },
        ListWorkspaces: async () => {
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.ShellListWorkspaces);
            if (!Array.isArray(res)) {
                return [];
            }
            return res.filter((item): item is JsonObject => isPlainJsonObject(item));
        },
        RemoveWorkspace: async (workspaceId: string) => {
            const trimmedId = typeof workspaceId === 'string' ? workspaceId.trim() : '';
            if (!trimmedId) {
                return false;
            }
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.ShellRemoveWorkspace, {
                WorkspaceId: trimmedId,
            });
            return res === true;
        },
        OnMenuAction: (listener: (action: DesktopShellMenuAction) => void) =>
            subscribeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.ShellMenuAction, (payload) => {
                const action = parseShellMenuAction(payload);
                if (action) {
                    listener(action);
                }
            }),
    });
}

function createFrozenMediaBridge(
    ipcRenderer: ElectronIpcRendererHost,
    platform: DesktopPlatform
): Readonly<DesktopPreloadMediaBridge> {
    return Object.freeze<DesktopPreloadMediaBridge>({
        GetPermissionStatus: async (kind: DesktopMediaPermissionKind) => {
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.MediaGetPermissionStatus, kind);
            return parseMediaAccessStatus(res);
        },
        GetAllPermissions: async () => {
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.MediaGetAllPermissions);
            return isPlainJsonObject(res)
                ? res
                : { Platform: platform, Microphone: 'unknown', Camera: 'unknown', Screen: 'unknown' };
        },
        AskForMediaAccess: async (kind: 'microphone' | 'camera') => {
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.MediaAskPermission, kind);
            return res === true;
        },
        OpenSystemPreferences: async (pane: DesktopSystemPreferencesPane) => {
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.MediaOpenSystemPreferences, pane);
            return res === true;
        },
        ListDisplaySources: async () => {
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.MediaListDisplaySources);
            return parseCaptureSourceArray(res);
        },
        SelectDisplaySource: async (requestId: string, sourceId: string, includeAudio: boolean = false) => {
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.MediaSelectDisplaySource, {
                RequestId: requestId,
                SourceId: sourceId,
                IncludeAudio: includeAudio,
            });
            return res === true;
        },
        CancelDisplaySelection: async (requestId: string) => {
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.MediaCancelDisplaySelection, requestId);
            return res === true;
        },
        OnDisplayPickerRequested: (listener: (payload: JsonObject) => void) =>
            subscribeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.MediaDisplayPickerRequested, (payload) => {
                if (isPlainJsonObject(payload)) {
                    listener(payload);
                }
            }),
        OnDisplayPickerDismissed: (listener: (payload: JsonObject) => void) =>
            subscribeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.MediaDisplayPickerDismissed, (payload) => {
                if (isPlainJsonObject(payload)) {
                    listener(payload);
                }
            }),
    });
}

function createFrozenCompanionBridge(
    ipcRenderer: ElectronIpcRendererHost
): Readonly<DesktopPreloadCompanionBridge> {
    return Object.freeze<DesktopPreloadCompanionBridge>({
        ToggleQuickSummon: async (voiceSessionActive: boolean = false) => {
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.CompanionToggleQuickSummon, {
                VoiceSessionActive: voiceSessionActive,
            });
            return res === true;
        },
        HideQuickSummon: async () => {
            await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.CompanionHideQuickSummon);
        },
        SubmitQuickSummon: async (payload: JsonObject) => {
            await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.CompanionSubmitQuickSummon, payload);
        },
        StartVoiceCall: async (payload?: JsonObject) => {
            await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.CompanionStartVoiceCall, payload ?? {});
        },
        GetState: async () => {
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.CompanionGetState);
            return isPlainJsonObject(res) ? res : {};
        },
        UpdateSummary: async (payload: JsonObject) => {
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.CompanionUpdateSummary, payload);
            return isPlainJsonObject(res) ? res : {};
        },
        ShowMiniBar: async (initialState?: JsonObject) => {
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.CompanionShowMiniBar, initialState ?? {});
            return isPlainJsonObject(res) ? res : {};
        },
        HideMiniBar: async () => {
            await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.CompanionHideMiniBar);
        },
        UpdateMiniBarState: async (patch: JsonObject) => {
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.CompanionUpdateMiniBarState, patch);
            return isPlainJsonObject(res) ? res : {};
        },
        SendMiniBarAction: async (action: string) => {
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.CompanionMiniBarAction, action);
            return isPlainJsonObject(res) ? res : {};
        },
        MarkNotificationRead: async (notificationId: string) => {
            const trimmed = typeof notificationId === 'string' ? notificationId.trim() : '';
            if (!trimmed) {
                return false;
            }
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.CompanionMarkNotificationRead, {
                NotificationId: trimmed,
            });
            return res === true;
        },
        QuitApp: async () => {
            await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.CompanionQuitApp);
        },
        OnMiniBarStateChanged: (listener: (payload: JsonObject) => void) =>
            subscribeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.CompanionMiniBarStateChanged, (payload) => {
                if (isPlainJsonObject(payload)) {
                    listener(payload);
                }
            }),
        OnMiniBarAction: (listener: (action: string) => void) =>
            subscribeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.CompanionMiniBarActionEvent, (payload) => {
                if (typeof payload === 'string') {
                    listener(payload);
                }
            }),
        OnQuickSummon: (listener: (payload: JsonObject) => void) =>
            subscribeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.CompanionQuickSummonEvent, (payload) => {
                if (isPlainJsonObject(payload)) {
                    listener(payload);
                }
            }),
        OnCompanionStateChanged: (listener: (payload: JsonObject) => void) =>
            subscribeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.CompanionStateChanged, (payload) => {
                if (isPlainJsonObject(payload)) {
                    listener(payload);
                }
            }),
        OnNotificationAction: (listener: (payload: JsonObject) => void) =>
            subscribeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.CompanionNotificationActionEvent, (payload) => {
                if (isPlainJsonObject(payload)) {
                    listener(payload);
                }
            }),
    });
}

function createFrozenControlBridge(
    ipcRenderer: ElectronIpcRendererHost
): Readonly<DesktopPreloadControlBridge> {
    return Object.freeze<DesktopPreloadControlBridge>({
        GetState: async () => {
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.ControlGetState);
            return isPlainJsonObject(res) ? res : {};
        },
        RequestLease: async (payload: JsonObject) => {
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.ControlRequestLease, payload);
            return isPlainJsonObject(res) ? res : {};
        },
        RespondConsent: async (payload: JsonObject) => {
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.ControlRespondConsent, payload);
            return isPlainJsonObject(res) ? res : null;
        },
        Pause: async (reason?: string) => {
            const res = await invokeAllowed(
                ipcRenderer,
                DESKTOP_IPC_CHANNELS.ControlPause,
                reason ? { Reason: reason } : {}
            );
            return isPlainJsonObject(res) ? res : {};
        },
        Resume: async () => {
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.ControlResume);
            return isPlainJsonObject(res) ? res : {};
        },
        Stop: async (reason?: string) => {
            const res = await invokeAllowed(
                ipcRenderer,
                DESKTOP_IPC_CHANNELS.ControlStop,
                reason ? { Reason: reason } : {}
            );
            return isPlainJsonObject(res) ? res : {};
        },
        CheckAccessibility: async () => {
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.ControlCheckAccessibility);
            return res === true;
        },
        RequestAccessibility: async () => {
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.ControlRequestAccessibility);
            return res === true;
        },
        GetAuditLog: async () => {
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.ControlGetAuditLog);
            if (!Array.isArray(res)) {
                return [];
            }
            return res.filter((item): item is JsonObject => isPlainJsonObject(item));
        },
        FlushAuditBuffer: async () => {
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.ControlFlushAuditBuffer);
            return typeof res === 'number' && Number.isFinite(res) ? res : 0;
        },
        ExecuteAction: async (payload: JsonObject) => {
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.ControlExecuteAction, payload);
            return isPlainJsonObject(res) ? res : {};
        },
        SetScreenShareState: async (active: boolean) => {
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.ControlSetScreenShareState, {
                Active: Boolean(active),
            });
            return isPlainJsonObject(res) ? res : {};
        },
        OnStateChanged: (listener: (payload: JsonObject) => void) =>
            subscribeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.ControlStateChanged, (payload) => {
                if (isPlainJsonObject(payload)) {
                    listener(payload);
                }
            }),
        OnConsentRequested: (listener: (payload: JsonObject) => void) =>
            subscribeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.ControlConsentRequested, (payload) => {
                if (isPlainJsonObject(payload)) {
                    listener(payload);
                }
            }),
        OnAuditEntryEmitted: (listener: (payload: JsonObject) => void) =>
            subscribeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.ControlAuditEntryEmitted, (payload) => {
                if (isPlainJsonObject(payload)) {
                    listener(payload);
                }
            }),
    });
}

function createFrozenNotetakerBridge(
    ipcRenderer: ElectronIpcRendererHost
): Readonly<DesktopPreloadNotetakerBridge> {
    return Object.freeze<DesktopPreloadNotetakerBridge>({
        GetState: async () => {
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.NotetakerGetState);
            return isPlainJsonObject(res)
                ? res
                : { Status: 'idle', SessionId: null, ScratchpadHudVisible: false, AnchorCount: 0, Anchors: [] };
        },
        ToggleScratchpadHud: async () => {
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.NotetakerToggleScratchpadHud);
            return res === true;
        },
        AddScratchpadAnchor: async (noteLine: string) => {
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.NotetakerAddScratchpadAnchor, noteLine);
            return isPlainJsonObject(res) ? res : {};
        },
        StopCapture: async () => {
            const res = await invokeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.NotetakerStopCapture);
            return isPlainJsonObject(res) ? res : {};
        },
        OnStateChanged: (listener: (snapshot: JsonObject) => void) =>
            subscribeAllowed(ipcRenderer, DESKTOP_IPC_CHANNELS.NotetakerStateChanged, (payload) => {
                if (isPlainJsonObject(payload)) {
                    listener(payload);
                }
            }),
    });
}

function parseMediaAccessStatus(value: RuntimeValue): DesktopMediaAccessStatus {
    if (
        value === 'not-determined' ||
        value === 'granted' ||
        value === 'denied' ||
        value === 'restricted' ||
        value === 'unknown'
    ) {
        return value;
    }
    return 'unknown';
}

function parseCaptureSourceArray(value: RuntimeValue): DesktopCaptureSourceDescriptor[] {
    if (!Array.isArray(value)) {
        return [];
    }
    const items: DesktopCaptureSourceDescriptor[] = [];
    for (const raw of value) {
        if (!isPlainJsonObject(raw)) {
            continue;
        }
        const id = Reflect.get(raw, 'Id');
        const name = Reflect.get(raw, 'Name');
        const kind = Reflect.get(raw, 'Kind');
        const thumbnailDataUrl = Reflect.get(raw, 'ThumbnailDataUrl');
        const displayId = Reflect.get(raw, 'DisplayId');
        const appIconDataUrl = Reflect.get(raw, 'AppIconDataUrl');
        if (
            typeof id === 'string' &&
            typeof name === 'string' &&
            (kind === 'screen' || kind === 'window') &&
            typeof thumbnailDataUrl === 'string'
        ) {
            items.push({
                Id: id,
                Name: name,
                Kind: kind,
                ThumbnailDataUrl: thumbnailDataUrl,
                ...(typeof displayId === 'string' ? { DisplayId: displayId } : {}),
                ...(typeof appIconDataUrl === 'string' ? { AppIconDataUrl: appIconDataUrl } : {}),
            });
        }
    }
    return items;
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
    readonly AllowedOrigins?: ReadonlySet<string>;
    readonly AllowDevAuth?: boolean;
}): DesktopPreloadBridgeApi {
    const allowedOrigins = params.AllowedOrigins ?? ALLOWED_SHELL_ORIGINS;
    AssertTrustedShellFrame(params.FrameContext, allowedOrigins);
    const bridge = CreateFrozenDesktopPreloadBridge(params.IpcRenderer, params.Platform, {
        AllowDevAuth: params.AllowDevAuth,
    });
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

const VALID_SHELL_MENU_ACTION_MAP: Readonly<Record<DesktopShellMenuAction, true>> = {
    'new-window': true,
    'close-tab': true,
    'reopen-tab': true,
    omnibar: true,
    back: true,
    forward: true,
    'tear-off-active-tab': true,
    'switch-workspace': true,
    'manage-workspaces': true,
    'check-for-updates': true,
};

function parseShellMenuAction(value: RuntimeValue): DesktopShellMenuAction | null {
    const candidate =
        typeof value === 'string'
            ? value
            : isPlainJsonObject(value)
              ? Reflect.get(value, 'Action')
              : null;
    if (typeof candidate === 'string' && Object.prototype.hasOwnProperty.call(VALID_SHELL_MENU_ACTION_MAP, candidate)) {
        return candidate as DesktopShellMenuAction;
    }
    return null;
}

const VALID_UPDATE_STATUS_MAP: Readonly<Record<UpdateStatus, true>> = {
    idle: true,
    checking: true,
    downloading: true,
    'ready-to-apply': true,
    'store-upgrade-required': true,
};

const VALID_UPDATE_PLATFORM_MAP: Readonly<Record<UpdatePlatform, true>> = {
    web: true,
    mobile: true,
    desktop: true,
};

const VALID_UPDATE_ERROR_CODE_MAP: Readonly<Record<UpdateErrorCode, true>> = {
    'network-offline': true,
    'check-failed': true,
    'download-failed': true,
    'signature-invalid': true,
    'apply-failed': true,
    'unsupported-platform': true,
    'unexpected-error': true,
};

const MIN_SNAPSHOT_DOWNLOAD_PROGRESS = 0; // Lower bound of normalized 0-100 download progress percentage
const MAX_SNAPSHOT_DOWNLOAD_PROGRESS = 100; // Upper bound of normalized 0-100 download progress percentage

function isPlainJsonObject(value: RuntimeValue): value is JsonObject {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: RuntimeValue): value is string {
    return typeof value === 'string' && value.trim().length > 0;
}

function isValidUpdateErrorDescriptor(value: RuntimeValue): value is UpdateErrorDescriptor {
    if (!isPlainJsonObject(value)) {
        return false;
    }
    const code = Reflect.get(value, 'code');
    const message = Reflect.get(value, 'message');
    const recoverable = Reflect.get(value, 'recoverable');
    const timestamp = Reflect.get(value, 'timestamp');
    if (typeof code !== 'string' || !Object.prototype.hasOwnProperty.call(VALID_UPDATE_ERROR_CODE_MAP, code)) {
        return false;
    }
    if (!isNonEmptyString(message) || typeof recoverable !== 'boolean') {
        return false;
    }
    return timestamp === undefined || isNonEmptyString(timestamp);
}

function isValidUpdateStateSnapshot(value: RuntimeValue): value is UpdateStateSnapshot {
    if (!isPlainJsonObject(value)) {
        return false;
    }
    const status = Reflect.get(value, 'status');
    if (typeof status !== 'string' || !Object.prototype.hasOwnProperty.call(VALID_UPDATE_STATUS_MAP, status)) {
        return false;
    }
    if (!isNonEmptyString(Reflect.get(value, 'currentVersion'))) {
        return false;
    }
    return hasValidOptionalSnapshotFields(value);
}

function hasValidOptionalSnapshotFields(value: JsonObject): boolean {
    const optionalStringFields = ['targetVersion', 'minSupportedClientVersion', 'releaseNotesUrl', 'lastCheckedAt'];
    for (const field of optionalStringFields) {
        const val = Reflect.get(value, field);
        if (val !== undefined && !isNonEmptyString(val)) {
            return false;
        }
    }
    const progress = Reflect.get(value, 'downloadProgress');
    if (
        progress !== undefined &&
        (typeof progress !== 'number' ||
            !Number.isFinite(progress) ||
            progress < MIN_SNAPSHOT_DOWNLOAD_PROGRESS ||
            progress > MAX_SNAPSHOT_DOWNLOAD_PROGRESS)
    ) {
        return false;
    }
    const platform = Reflect.get(value, 'platform');
    if (
        platform !== undefined &&
        (typeof platform !== 'string' || !Object.prototype.hasOwnProperty.call(VALID_UPDATE_PLATFORM_MAP, platform))
    ) {
        return false;
    }
    const error = Reflect.get(value, 'error');
    return error === undefined || isValidUpdateErrorDescriptor(error);
}

function expectSnapshot(value: RuntimeValue): UpdateStateSnapshot {
    if (!isValidUpdateStateSnapshot(value)) {
        throw new DesktopSecurityError('Expected valid UpdateStateSnapshot payload over IPC bridge.');
    }
    return value;
}
