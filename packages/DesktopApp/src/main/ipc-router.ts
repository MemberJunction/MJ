/**
 * @fileoverview Strongly typed Electron main-process IPC router for `@memberjunction/desktop-app`.
 *
 * Wires every allowlisted channel in {@link DESKTOP_IPC_CHANNELS} to {@link KeychainAuthAdapter},
 * {@link ElectronUpdateHostAdapter}, {@link DesktopNotificationManager},
 * {@link DesktopDeepLinkRouter}, {@link DesktopTrayController},
 * {@link PinnedDesktopWidgetsManager}, and {@link DesktopAppShell} with strict runtime payload
 * validation, fail-closed unknown channel rejection, and idempotent `Dispose()` cleanup.
 */

import {
    IsJsonObject,
    IsNonEmptyString,
    IsPlainObject,
    type JsonArray,
    type JsonObject,
    type JsonValue,
    type RuntimeValue,
    type UpdateStateSnapshot,
    type WidgetOpenRecordDisposition,
    type WidgetOpenRecordRequest,
    type WidgetRecordKeyField,
} from '@memberjunction/interactive-component-types';
import type { DesktopPrimaryRoute, ElectronUpdateHostAdapter } from '../adapters/electron-update-host-adapter.js';
import {
    KeychainAuthError,
    ValidateDesktopServerUrl,
    type DesktopAuthProvider,
    type DesktopPkceStartRequest,
    type KeychainAuthAdapter,
    type ShellAuthSession,
} from '../adapters/keychain-auth-adapter.js';
import {
    IsDisplayBounds,
    SerializeDisplayBounds,
    type DisplayBounds,
    type ElectronBrowserWindow,
    type ElectronIpcInvokeContext,
    type ElectronIpcMainHost,
} from '../contracts/electron-host.js';
import {
    DESKTOP_IPC_CHANNELS,
    DesktopSecurityError,
    ValidateIpcChannel,
    type DesktopIpcChannel,
} from '../preload/desktop-preload-bridge.js';
import type { DesktopAppShell, DesktopNavigationState, TearOffDashboardOptions } from './desktop-app-shell.js';
import type { DesktopNotetakerController, DesktopNotetakerStateSnapshot } from './notetaker-capture-controller.js';
import {
    ParseMjDeepLink,
    type DesktopDeepLinkRouter,
    type DesktopNotificationActionEvent,
    type DesktopNotificationActionItem,
    type DesktopNotificationInput,
    type DesktopNotificationManager,
} from './notifications-and-deeplinks.js';
import type {
    DesktopTrayController,
    DesktopWidgetPinMode,
    PinnedDesktopWidgetConfig,
    PinnedDesktopWidgetsManager,
} from './tray-and-pinned-widgets.js';

/** Handler function invoked by {@link RegisterDesktopIpcHandlers} for a validated invoke channel. */
export type DesktopIpcInvokeHandler = (
    payload: JsonValue | undefined,
    context?: ElectronIpcInvokeContext
) => Promise<JsonValue | void> | JsonValue | void;

/** Main-to-renderer auth session status notification payload (never carries raw OAuth codes). */
export interface DesktopAuthSessionChangedEvent {
    readonly Authenticated: boolean;
    readonly ServerUrl?: string;
    readonly Provider?: DesktopAuthProvider;
    readonly Error?: string;
}

/** Allowlisted request/response channels registered on `ElectronIpcMainHost.Handle`. */
export const DESKTOP_INVOKE_IPC_CHANNELS: readonly DesktopIpcChannel[] = Object.freeze([
    DESKTOP_IPC_CHANNELS.AuthGetSession,
    DESKTOP_IPC_CHANNELS.AuthSaveSession,
    DESKTOP_IPC_CHANNELS.AuthClearSession,
    DESKTOP_IPC_CHANNELS.AuthHasSession,
    DESKTOP_IPC_CHANNELS.AuthStartPkceLogin,
    DESKTOP_IPC_CHANNELS.UpdateGetSnapshot,
    DESKTOP_IPC_CHANNELS.UpdateCheck,
    DESKTOP_IPC_CHANNELS.UpdateApply,
    DESKTOP_IPC_CHANNELS.NotifyShow,
    DESKTOP_IPC_CHANNELS.NotifySetBadge,
    DESKTOP_IPC_CHANNELS.DeepLinkOpenExternal,
    DESKTOP_IPC_CHANNELS.ShellNavigate,
    DESKTOP_IPC_CHANNELS.ShellTearOffDashboard,
    DESKTOP_IPC_CHANNELS.ShellRecordOpenRequested,
    DESKTOP_IPC_CHANNELS.WindowMinimize,
    DESKTOP_IPC_CHANNELS.WindowToggleMaximize,
    DESKTOP_IPC_CHANNELS.WindowClose,
    DESKTOP_IPC_CHANNELS.WindowGetState,
    DESKTOP_IPC_CHANNELS.WindowOpenNew,
    DESKTOP_IPC_CHANNELS.WidgetPinDesktop,
    DESKTOP_IPC_CHANNELS.WidgetUnpinDesktop,
    DESKTOP_IPC_CHANNELS.WidgetEmitIntent,
    DESKTOP_IPC_CHANNELS.NotetakerGetState,
    DESKTOP_IPC_CHANNELS.NotetakerToggleScratchpadHud,
    DESKTOP_IPC_CHANNELS.NotetakerAddScratchpadAnchor,
    DESKTOP_IPC_CHANNELS.NotetakerStopCapture,
]);

/** Allowlisted main-to-renderer event push channels emitted to trusted desktop windows. */
export const DESKTOP_EVENT_IPC_CHANNELS: readonly DesktopIpcChannel[] = Object.freeze([
    DESKTOP_IPC_CHANNELS.AuthSessionChanged,
    DESKTOP_IPC_CHANNELS.UpdateStateChanged,
    DESKTOP_IPC_CHANNELS.NotifyActionClicked,
    DESKTOP_IPC_CHANNELS.DeepLinkReceived,
    DESKTOP_IPC_CHANNELS.ShellNavigateEvent,
    DESKTOP_IPC_CHANNELS.NotetakerStateChanged,
]);

const INVOKE_CHANNEL_SET: ReadonlySet<string> = new Set(DESKTOP_INVOKE_IPC_CHANNELS);

/** Dependency bundle wired into {@link RegisterDesktopIpcHandlers}. */
export interface DesktopIpcRouterOptions {
    readonly IpcMain: ElectronIpcMainHost;
    readonly AppShell: DesktopAppShell;
    readonly AuthAdapter: KeychainAuthAdapter;
    readonly UpdateAdapter: ElectronUpdateHostAdapter;
    readonly NotificationManager: DesktopNotificationManager;
    readonly DeepLinkRouter: DesktopDeepLinkRouter;
    readonly TrayController: DesktopTrayController;
    readonly PinnedWidgetsManager: PinnedDesktopWidgetsManager;
    readonly NotetakerController?: DesktopNotetakerController;
    readonly OnWidgetIntent?: (intentName: string, payload: JsonObject) => Promise<JsonValue | void> | JsonValue | void;
    readonly BroadcastToWindows?: (channel: DesktopIpcChannel, payload: JsonValue) => void;
}

/** Lifecycle handle returned by {@link RegisterDesktopIpcHandlers}. */
export interface DesktopIpcRouterHandle {
    readonly RegisteredChannels: readonly DesktopIpcChannel[];
    readonly InvokeChannels: readonly DesktopIpcChannel[];
    readonly EventChannels: readonly DesktopIpcChannel[];
    readonly IsDisposed: () => boolean;
    InvokeChannel(
        channel: string,
        payload?: JsonValue,
        context?: ElectronIpcInvokeContext
    ): Promise<JsonValue | void>;
    EmitAuthSessionChanged(event: DesktopAuthSessionChangedEvent): void;
    EmitUpdateSnapshot(snapshot: UpdateStateSnapshot): void;
    EmitNotificationAction(event: DesktopNotificationActionEvent): void;
    EmitDeepLinkReceived(url: string): void;
    EmitNotetakerStateChanged(snapshot: DesktopNotetakerStateSnapshot): void;
    Dispose(): void;
}

/**
 * Registers strongly typed handlers for every channel in {@link DESKTOP_IPC_CHANNELS} on
 * `options.IpcMain`, enforcing strict payload validation, fail-closed unknown channel rejection,
 * live main-to-renderer event forwarding, and clean `Dispose()` unregistration.
 */
export function RegisterDesktopIpcHandlers(options: DesktopIpcRouterOptions): DesktopIpcRouterHandle {
    const handlers = buildInvokeHandlerMap(options);
    const broadcast = options.BroadcastToWindows ?? ((ch, payload) => broadcastToShellWindows(options.AppShell, ch, payload));
    let disposed = false;

    for (const [channel, handler] of handlers.entries()) {
        options.IpcMain.Handle(ValidateIpcChannel(channel), handler);
    }

    const emitUpdateSnapshot = (snapshot: UpdateStateSnapshot): void => {
        if (!disposed) {
            broadcast(DESKTOP_IPC_CHANNELS.UpdateStateChanged, serializeUpdateSnapshot(snapshot));
        }
    };

    const emitNotificationAction = (event: DesktopNotificationActionEvent): void => {
        if (!disposed) {
            broadcast(DESKTOP_IPC_CHANNELS.NotifyActionClicked, serializeNotificationActionEvent(event));
        }
    };

    const emitAuthSessionChanged = (event: DesktopAuthSessionChangedEvent): void => {
        if (disposed) {
            return;
        }
        const payload: JsonObject = {
            Authenticated: event.Authenticated,
            ...(event.ServerUrl ? { ServerUrl: event.ServerUrl } : {}),
            ...(event.Provider ? { Provider: event.Provider } : {}),
            ...(event.Error ? { Error: event.Error } : {}),
        };
        broadcast(DESKTOP_IPC_CHANNELS.AuthSessionChanged, payload);
    };

    const emitDeepLinkReceived = (url: string): void => {
        if (disposed) {
            return;
        }
        const parsed = ParseMjDeepLink(url);
        if (!parsed) {
            throw new DesktopSecurityError(`Rejected invalid mj:// deep link broadcast "${url}".`);
        }
        if (parsed.Kind === 'auth') {
            throw new DesktopSecurityError(
                'Refused to broadcast sensitive mj://auth/callback URL containing OAuth credentials to renderer windows.'
            );
        }
        broadcast(DESKTOP_IPC_CHANNELS.DeepLinkReceived, parsed.RawUrl);
    };

    const emitNotetakerStateChanged = (snapshot: DesktopNotetakerStateSnapshot): void => {
        if (!disposed) {
            broadcast(DESKTOP_IPC_CHANNELS.NotetakerStateChanged, {
                Status: snapshot.Status,
                SessionId: snapshot.SessionId,
                Title: snapshot.Title,
                ElapsedMs: snapshot.ElapsedMs,
                ShardsUploaded: snapshot.ShardsUploaded,
                ScratchpadHudVisible: snapshot.ScratchpadHudVisible,
                AnchorCount: snapshot.AnchorCount,
            });
        }
    };

    const unsubUpdate = options.UpdateAdapter.Subscribe(emitUpdateSnapshot);

    return {
        RegisteredChannels: Object.freeze([...DESKTOP_INVOKE_IPC_CHANNELS, ...DESKTOP_EVENT_IPC_CHANNELS]),
        InvokeChannels: DESKTOP_INVOKE_IPC_CHANNELS,
        EventChannels: DESKTOP_EVENT_IPC_CHANNELS,
        IsDisposed: () => disposed,
        InvokeChannel: async (
            channel: string,
            payload?: JsonValue,
            context?: ElectronIpcInvokeContext
        ): Promise<JsonValue | void> => {
            if (disposed) {
                throw new DesktopSecurityError(`Cannot invoke IPC channel "${channel}" after router Dispose().`);
            }
            const validated = ValidateIpcChannel(channel);
            if (!INVOKE_CHANNEL_SET.has(validated)) {
                throw new DesktopSecurityError(`Event-only IPC channel "${validated}" cannot be invoked directly.`);
            }
            const handler = handlers.get(validated);
            if (!handler) {
                throw new DesktopSecurityError(`No handler registered for IPC channel "${validated}".`);
            }
            return handler(payload, context);
        },
        EmitAuthSessionChanged: emitAuthSessionChanged,
        EmitUpdateSnapshot: emitUpdateSnapshot,
        EmitNotificationAction: emitNotificationAction,
        EmitDeepLinkReceived: emitDeepLinkReceived,
        EmitNotetakerStateChanged: emitNotetakerStateChanged,
        Dispose: (): void => {
            if (disposed) {
                return;
            }
            disposed = true;
            unsubUpdate();
            for (const channel of handlers.keys()) {
                options.IpcMain.RemoveHandler(channel);
            }
            handlers.clear();
        },
    };
}

function buildInvokeHandlerMap(options: DesktopIpcRouterOptions): Map<DesktopIpcChannel, DesktopIpcInvokeHandler> {
    const handlers = new Map<DesktopIpcChannel, DesktopIpcInvokeHandler>();

    handlers.set(DESKTOP_IPC_CHANNELS.AuthGetSession, async (payload) => {
        assertEmptyPayload(payload, DESKTOP_IPC_CHANNELS.AuthGetSession);
        const session = await options.AuthAdapter.GetSession();
        return session ? serializeShellAuthSession(session) : null;
    });
    handlers.set(DESKTOP_IPC_CHANNELS.AuthSaveSession, async (payload) => {
        await options.AuthAdapter.SaveSession(parseAuthSessionPayload(payload));
    });
    handlers.set(DESKTOP_IPC_CHANNELS.AuthClearSession, async (payload) => {
        assertEmptyPayload(payload, DESKTOP_IPC_CHANNELS.AuthClearSession);
        await options.AuthAdapter.ClearSession();
    });
    handlers.set(DESKTOP_IPC_CHANNELS.AuthHasSession, async (payload) => {
        assertEmptyPayload(payload, DESKTOP_IPC_CHANNELS.AuthHasSession);
        return options.AuthAdapter.IsAuthenticated();
    });
    handlers.set(DESKTOP_IPC_CHANNELS.AuthStartPkceLogin, async (payload) => {
        const req = parsePkceStartPayload(payload);
        const started = await options.AuthAdapter.BeginInteractivePkceLogin(req);
        return options.DeepLinkRouter.OpenExternalSafeUrl(started.AuthorizationUrl);
    });

    handlers.set(DESKTOP_IPC_CHANNELS.UpdateGetSnapshot, (payload) => {
        assertEmptyPayload(payload, DESKTOP_IPC_CHANNELS.UpdateGetSnapshot);
        return serializeUpdateSnapshot(options.UpdateAdapter.CurrentSnapshot);
    });
    handlers.set(DESKTOP_IPC_CHANNELS.UpdateCheck, async (payload) => {
        assertEmptyPayload(payload, DESKTOP_IPC_CHANNELS.UpdateCheck);
        return serializeUpdateSnapshot(await options.UpdateAdapter.CheckForUpdates());
    });
    handlers.set(DESKTOP_IPC_CHANNELS.UpdateApply, async (payload) => {
        assertEmptyPayload(payload, DESKTOP_IPC_CHANNELS.UpdateApply);
        await options.UpdateAdapter.ApplyUpdate();
    });

    handlers.set(DESKTOP_IPC_CHANNELS.NotifyShow, (payload) => {
        const res = options.NotificationManager.ShowNotification(parseNotificationInput(payload));
        return serializeNotificationDispatchResult(res);
    });
    handlers.set(DESKTOP_IPC_CHANNELS.NotifySetBadge, (payload) => {
        return options.NotificationManager.SetBadgeCount(parseNonNegativeInteger(payload, 'BadgeCount'));
    });

    handlers.set(DESKTOP_IPC_CHANNELS.DeepLinkOpenExternal, async (payload) => {
        const url = expectNonEmptyString(payload, 'ExternalUrl');
        return options.DeepLinkRouter.OpenExternalSafeUrl(url);
    });

    handlers.set(DESKTOP_IPC_CHANNELS.ShellNavigate, async (payload) => {
        await options.AppShell.NavigateMain(parseNavigationState(payload));
    });
    handlers.set(DESKTOP_IPC_CHANNELS.ShellTearOffDashboard, async (payload) => {
        const parsed = parseTearOffDashboardPayload(payload);
        const win = await options.AppShell.TearOffDashboard(parsed.DashboardId, parsed.Options);
        return win.Id;
    });
    handlers.set(DESKTOP_IPC_CHANNELS.ShellRecordOpenRequested, async (payload) => {
        await options.AppShell.OpenRecord(parseOpenRecordRequest(payload));
    });
    handlers.set(DESKTOP_IPC_CHANNELS.WindowMinimize, (payload, context) => {
        assertEmptyPayload(payload, DESKTOP_IPC_CHANNELS.WindowMinimize);
        options.AppShell.MinimizeMainWindow(context?.SenderWindowId);
    });
    handlers.set(DESKTOP_IPC_CHANNELS.WindowToggleMaximize, (payload, context) => {
        assertEmptyPayload(payload, DESKTOP_IPC_CHANNELS.WindowToggleMaximize);
        return options.AppShell.ToggleMaximizeMainWindow(context?.SenderWindowId);
    });
    handlers.set(DESKTOP_IPC_CHANNELS.WindowClose, (payload, context) => {
        assertEmptyPayload(payload, DESKTOP_IPC_CHANNELS.WindowClose);
        options.AppShell.CloseMainWindow(context?.SenderWindowId);
    });
    handlers.set(DESKTOP_IPC_CHANNELS.WindowGetState, (payload, context) => {
        assertEmptyPayload(payload, DESKTOP_IPC_CHANNELS.WindowGetState);
        const state = options.AppShell.GetMainWindowState(context?.SenderWindowId);
        return {
            IsMaximized: state.IsMaximized,
            IsFullScreen: state.IsFullScreen,
            Platform: state.Platform,
        };
    });
    handlers.set(DESKTOP_IPC_CHANNELS.WindowOpenNew, async (payload) => {
        assertEmptyPayload(payload, DESKTOP_IPC_CHANNELS.WindowOpenNew);
        const win = await options.AppShell.OpenAdditionalWindow();
        return win.Id;
    });

    handlers.set(DESKTOP_IPC_CHANNELS.WidgetPinDesktop, async (payload) => {
        const entry = await options.PinnedWidgetsManager.PinWidget(parsePinnedWidgetConfig(payload));
        return {
            PlacementId: entry.Config.PlacementId,
            PinMode: entry.Config.PinMode,
            Bounds: SerializeDisplayBounds(entry.Config.Bounds),
        };
    });
    handlers.set(DESKTOP_IPC_CHANNELS.WidgetUnpinDesktop, async (payload) => {
        return options.PinnedWidgetsManager.UnpinWidget(expectNonEmptyString(payload, 'PlacementId'));
    });
    handlers.set(DESKTOP_IPC_CHANNELS.WidgetEmitIntent, async (payload) => {
        return dispatchWidgetIntent(options, parseWidgetIntentPayload(payload));
    });

    handlers.set(DESKTOP_IPC_CHANNELS.NotetakerGetState, (payload) => {
        assertEmptyPayload(payload, DESKTOP_IPC_CHANNELS.NotetakerGetState);
        if (!options.NotetakerController) {
            return { Status: 'idle', SessionId: null, ScratchpadHudVisible: false, AnchorCount: 0 };
        }
        return options.NotetakerController.GetSerializableState();
    });
    handlers.set(DESKTOP_IPC_CHANNELS.NotetakerToggleScratchpadHud, async (payload) => {
        assertEmptyPayload(payload, DESKTOP_IPC_CHANNELS.NotetakerToggleScratchpadHud);
        if (!options.NotetakerController) {
            throw new DesktopSecurityError('NotetakerController is not configured on this desktop shell.');
        }
        return options.NotetakerController.ToggleScratchpadHud();
    });
    handlers.set(DESKTOP_IPC_CHANNELS.NotetakerAddScratchpadAnchor, async (payload) => {
        if (!options.NotetakerController) {
            throw new DesktopSecurityError('NotetakerController is not configured on this desktop shell.');
        }
        const noteLine = expectNonEmptyString(payload, 'NoteLine');
        const anchor = await options.NotetakerController.AddScratchpadAnchor(noteLine);
        return {
            AnchorId: anchor.AnchorId,
            NoteLine: anchor.NoteLine,
            RecordingOffsetMs: anchor.RecordingOffsetMs,
            AnchoredAtIso: anchor.AnchoredAtIso,
        };
    });
    handlers.set(DESKTOP_IPC_CHANNELS.NotetakerStopCapture, async (payload) => {
        assertEmptyPayload(payload, DESKTOP_IPC_CHANNELS.NotetakerStopCapture);
        if (!options.NotetakerController) {
            throw new DesktopSecurityError('NotetakerController is not configured on this desktop shell.');
        }
        await options.NotetakerController.StopCapture();
        return options.NotetakerController.GetSerializableState();
    });

    return handlers;
}

async function dispatchWidgetIntent(
    options: DesktopIpcRouterOptions,
    intent: { IntentName: string; Payload: JsonObject }
): Promise<JsonValue | void> {
    switch (intent.IntentName) {
        case 'RecordOpenRequested': {
            const sourceSurface = Reflect.get(intent.Payload, 'SourceSurface');
            const placementId = Reflect.get(intent.Payload, 'PlacementId');
            const requestSource = Reflect.get(intent.Payload, 'Request') ?? intent.Payload;
            const request = parseOpenRecordRequest(requestSource);
            if (sourceSurface === 'tray') {
                await options.TrayController.HandleRecordOpenRequested(request);
                return;
            }
            if (IsNonEmptyString(placementId)) {
                await options.PinnedWidgetsManager.EmitRecordOpenRequested(placementId.trim(), request);
                return;
            }
            await options.AppShell.OpenRecord(request);
            return;
        }
        case 'TrayTogglePopover': {
            const boundsRaw = Reflect.get(intent.Payload, 'Bounds');
            const bounds = boundsRaw === undefined ? undefined : parseBoundsOrThrow(boundsRaw, 'TrayTogglePopover.Bounds');
            return options.TrayController.TogglePopover(bounds);
        }
        case 'TrayShowPopover': {
            const boundsRaw = Reflect.get(intent.Payload, 'Bounds');
            const bounds = boundsRaw === undefined ? undefined : parseBoundsOrThrow(boundsRaw, 'TrayShowPopover.Bounds');
            const win = await options.TrayController.ShowPopover(bounds);
            return win.Id;
        }
        case 'TrayHidePopover': {
            options.TrayController.HidePopover();
            return;
        }
        case 'TrayOpenMainShell': {
            const win = await options.AppShell.EnsureMainWindow();
            return win.Id;
        }
        case 'WidgetSetPinMode': {
            const placementId = expectNonEmptyString(Reflect.get(intent.Payload, 'PlacementId'), 'WidgetSetPinMode.PlacementId');
            const pinMode = parsePinMode(Reflect.get(intent.Payload, 'PinMode'));
            return options.PinnedWidgetsManager.SetPinMode(placementId, pinMode);
        }
        default: {
            if (options.OnWidgetIntent) {
                return options.OnWidgetIntent(intent.IntentName, intent.Payload);
            }
            throw new DesktopSecurityError(`Unsupported widget intent "${intent.IntentName}" rejected by IPC router.`);
        }
    }
}

function broadcastToShellWindows(shell: DesktopAppShell, channel: DesktopIpcChannel, payload: JsonValue): void {
    const targets: ElectronBrowserWindow[] = [];
    if (shell.MainWindow) {
        targets.push(shell.MainWindow);
    }
    if (shell.QuickSummonWindow) {
        targets.push(shell.QuickSummonWindow);
    }
    for (const win of shell.OpenDashboardWindows.values()) {
        if (!win.IsDestroyed()) {
            targets.push(win);
        }
    }
    for (const win of shell.SecondaryWindows) {
        if (!win.IsDestroyed()) {
            targets.push(win);
        }
    }
    for (const win of targets) {
        win.Send(channel, payload);
    }
}

function assertEmptyPayload(payload: RuntimeValue, channel: DesktopIpcChannel): void {
    if (payload !== undefined && payload !== null) {
        throw new DesktopSecurityError(`IPC channel "${channel}" does not accept a payload.`);
    }
}

function expectNonEmptyString(value: RuntimeValue, label: string): string {
    if (!IsNonEmptyString(value)) {
        throw new DesktopSecurityError(`Invalid IPC payload: "${label}" must be a non-empty string.`);
    }
    return value.trim();
}

function expectOptionalString(obj: object, field: string, label: string): string | undefined {
    if (!(field in obj)) {
        return undefined;
    }
    const val = Reflect.get(obj, field);
    if (val === undefined) {
        return undefined;
    }
    if (typeof val !== 'string') {
        throw new DesktopSecurityError(`Invalid IPC payload: "${label}" must be a string.`);
    }
    return val;
}

function expectOptionalBoolean(obj: object, field: string, label: string): boolean | undefined {
    if (!(field in obj)) {
        return undefined;
    }
    const val = Reflect.get(obj, field);
    if (val === undefined) {
        return undefined;
    }
    if (typeof val !== 'boolean') {
        throw new DesktopSecurityError(`Invalid IPC payload: "${label}" must be a boolean.`);
    }
    return val;
}

function parseNonNegativeInteger(value: RuntimeValue, label: string): number {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
        throw new DesktopSecurityError(`Invalid IPC payload: "${label}" must be a finite non-negative number.`);
    }
    return Math.floor(value);
}

function parseBoundsOrThrow(value: RuntimeValue, label: string): DisplayBounds {
    if (!IsDisplayBounds(value)) {
        throw new DesktopSecurityError(`Invalid IPC payload: "${label}" must be a valid DisplayBounds object.`);
    }
    return value;
}

function parseAuthProvider(value: RuntimeValue): DesktopAuthProvider {
    if (value === 'auth0' || value === 'entra' || value === 'oidc') {
        return value;
    }
    throw new DesktopSecurityError('Invalid IPC payload: "Provider" must be auth0, entra, or oidc.');
}

function parseAuthSessionPayload(payload: RuntimeValue): ShellAuthSession {
    if (!IsPlainObject(payload)) {
        throw new DesktopSecurityError('Invalid IPC payload: AuthSaveSession requires an object.');
    }
    const accessToken = expectNonEmptyString(Reflect.get(payload, 'AccessToken'), 'AccessToken');
    const expiresAt = Reflect.get(payload, 'ExpiresAtEpochMs');
    if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt) || expiresAt <= 0) {
        throw new DesktopSecurityError('Invalid IPC payload: "ExpiresAtEpochMs" must be a positive finite number.');
    }
    const issuedAt = Reflect.get(payload, 'IssuedAtEpochMs');
    if (issuedAt !== undefined && (typeof issuedAt !== 'number' || !Number.isFinite(issuedAt) || issuedAt < 0)) {
        throw new DesktopSecurityError('Invalid IPC payload: "IssuedAtEpochMs" must be a finite number.');
    }
    const rawServerUrl = expectOptionalString(payload, 'ServerUrl', 'ServerUrl');
    const validatedServerUrl = rawServerUrl !== undefined && rawServerUrl.trim().length > 0
        ? parseValidatedServerUrl(rawServerUrl, 'ServerUrl')
        : undefined;
    return {
        AccessToken: accessToken,
        ExpiresAtEpochMs: expiresAt,
        Provider: parseAuthProvider(Reflect.get(payload, 'Provider')),
        ...(validatedServerUrl ? { ServerUrl: validatedServerUrl } : {}),
        RefreshToken: expectOptionalString(payload, 'RefreshToken', 'RefreshToken'),
        IdToken: expectOptionalString(payload, 'IdToken', 'IdToken'),
        TokenType: expectOptionalString(payload, 'TokenType', 'TokenType'),
        Scope: expectOptionalString(payload, 'Scope', 'Scope'),
        UserId: expectOptionalString(payload, 'UserId', 'UserId'),
        Email: expectOptionalString(payload, 'Email', 'Email'),
        ...(typeof issuedAt === 'number' ? { IssuedAtEpochMs: issuedAt } : {}),
    };
}

function parsePkceStartPayload(payload: RuntimeValue): DesktopPkceStartRequest {
    if (!IsPlainObject(payload)) {
        throw new DesktopSecurityError('Invalid IPC payload: AuthStartPkceLogin requires an object.');
    }
    const clientId = expectNonEmptyString(Reflect.get(payload, 'ClientId'), 'ClientId');
    const serverUrl = parseValidatedServerUrl(
        expectNonEmptyString(Reflect.get(payload, 'ServerUrl'), 'ServerUrl'),
        'ServerUrl'
    );
    const provider = parseAuthProvider(Reflect.get(payload, 'Provider'));
    const issuer = expectOptionalString(payload, 'Issuer', 'Issuer');
    const authorizationEndpoint = expectOptionalString(payload, 'AuthorizationEndpoint', 'AuthorizationEndpoint');
    const tokenEndpoint = expectOptionalString(payload, 'TokenEndpoint', 'TokenEndpoint');
    const scope = expectOptionalString(payload, 'Scope', 'Scope');
    const audience = expectOptionalString(payload, 'Audience', 'Audience');
    return {
        ClientId: clientId,
        ServerUrl: serverUrl,
        Provider: provider,
        ...(issuer ? { Issuer: issuer.trim() } : {}),
        ...(authorizationEndpoint ? { AuthorizationEndpoint: authorizationEndpoint.trim() } : {}),
        ...(tokenEndpoint ? { TokenEndpoint: tokenEndpoint.trim() } : {}),
        ...(scope ? { Scope: scope.trim() } : {}),
        ...(audience ? { Audience: audience.trim() } : {}),
    };
}

function parseValidatedServerUrl(rawUrl: string, label: string): string {
    try {
        return ValidateDesktopServerUrl(rawUrl);
    } catch (err) {
        const message = err instanceof KeychainAuthError ? err.message : `Invalid "${label}" URL.`;
        throw new DesktopSecurityError(`Invalid IPC payload: ${message}`);
    }
}

function parseNotificationInput(payload: RuntimeValue): DesktopNotificationInput {
    if (!IsPlainObject(payload)) {
        throw new DesktopSecurityError('Invalid IPC payload: NotifyShow requires an object.');
    }
    const title = expectNonEmptyString(Reflect.get(payload, 'Title'), 'Title');
    const body = Reflect.get(payload, 'Body');
    if (typeof body !== 'string') {
        throw new DesktopSecurityError('Invalid IPC payload: "Body" must be a string.');
    }
    const clickUrl = expectOptionalString(payload, 'ClickDeepLinkUrl', 'ClickDeepLinkUrl');
    if (clickUrl !== undefined && !ParseMjDeepLink(clickUrl)) {
        throw new DesktopSecurityError('Invalid IPC payload: "ClickDeepLinkUrl" must be a valid mj:// deep link.');
    }
    const actionsRaw = Reflect.get(payload, 'Actions');
    const actions = actionsRaw === undefined ? undefined : parseNotificationActions(actionsRaw);
    return {
        Title: title,
        Body: body,
        Tag: expectOptionalString(payload, 'Tag', 'Tag'),
        Urgent: expectOptionalBoolean(payload, 'Urgent', 'Urgent'),
        Silent: expectOptionalBoolean(payload, 'Silent', 'Silent'),
        IncrementBadge: expectOptionalBoolean(payload, 'IncrementBadge', 'IncrementBadge'),
        ClickDeepLinkUrl: clickUrl,
        Actions: actions,
    };
}

function parseNotificationActions(raw: RuntimeValue): readonly DesktopNotificationActionItem[] {
    if (!Array.isArray(raw)) {
        throw new DesktopSecurityError('Invalid IPC payload: "Actions" must be an array.');
    }
    return raw.map((item, idx) => {
        if (!IsPlainObject(item)) {
            throw new DesktopSecurityError(`Invalid IPC payload: "Actions[${idx}]" must be an object.`);
        }
        const label = expectNonEmptyString(Reflect.get(item, 'Label'), `Actions[${idx}].Label`);
        const deepLinkUrl = expectOptionalString(item, 'DeepLinkUrl', `Actions[${idx}].DeepLinkUrl`);
        if (deepLinkUrl !== undefined && !ParseMjDeepLink(deepLinkUrl)) {
            throw new DesktopSecurityError(`Invalid IPC payload: "Actions[${idx}].DeepLinkUrl" must be a valid mj:// link.`);
        }
        return {
            Label: label,
            DeepLinkUrl: deepLinkUrl,
            ActionId: expectOptionalString(item, 'ActionId', `Actions[${idx}].ActionId`),
        };
    });
}

function parsePrimaryRoute(value: RuntimeValue): DesktopPrimaryRoute {
    if (value === 'chat' || value === 'dashboards' || value === 'explorer') {
        return value;
    }
    throw new DesktopSecurityError('Invalid IPC payload: "Route" must be chat, dashboards, or explorer.');
}

function parseNavigationState(payload: RuntimeValue): DesktopNavigationState {
    if (!IsPlainObject(payload)) {
        throw new DesktopSecurityError('Invalid IPC payload: ShellNavigate requires an object.');
    }
    const route = parsePrimaryRoute(Reflect.get(payload, 'Route'));
    const paramsRaw = Reflect.get(payload, 'Params');
    if (paramsRaw !== undefined && !IsJsonObject(paramsRaw)) {
        throw new DesktopSecurityError('Invalid IPC payload: "Params" must be a plain JSON object.');
    }
    const source: object = IsPlainObject(paramsRaw) ? paramsRaw : payload;
    return {
        Route: route,
        ChatConversationId: expectOptionalString(source, 'ChatConversationId', 'ChatConversationId'),
        DashboardId: expectOptionalString(source, 'DashboardId', 'DashboardId'),
        EntityName: expectOptionalString(source, 'EntityName', 'EntityName'),
        RecordKey: expectOptionalString(source, 'RecordKey', 'RecordKey'),
        ApprovalId: expectOptionalString(source, 'ApprovalId', 'ApprovalId'),
        AppSlug: expectOptionalString(source, 'AppSlug', 'AppSlug'),
        VoiceSessionActive: expectOptionalBoolean(source, 'VoiceSessionActive', 'VoiceSessionActive'),
    };
}

function parseTearOffDashboardPayload(
    payload: RuntimeValue
): { DashboardId: string; Options: TearOffDashboardOptions } {
    if (typeof payload === 'string') {
        return { DashboardId: expectNonEmptyString(payload, 'DashboardId'), Options: {} };
    }
    if (!IsPlainObject(payload)) {
        throw new DesktopSecurityError('Invalid IPC payload: ShellTearOffDashboard requires a dashboardId string or options object.');
    }
    const dashboardId = expectNonEmptyString(Reflect.get(payload, 'DashboardId'), 'DashboardId');
    const title = expectOptionalString(payload, 'Title', 'Title');
    const boundsRaw = Reflect.get(payload, 'Bounds');
    const bounds = boundsRaw === undefined ? undefined : parseBoundsOrThrow(boundsRaw, 'TearOffDashboard.Bounds');
    return {
        DashboardId: dashboardId,
        Options: { Title: title, Bounds: bounds },
    };
}

function parseOpenMode(value: RuntimeValue): WidgetOpenRecordDisposition | undefined {
    if (value === undefined) {
        return undefined;
    }
    if (value === 'default' || value === 'tab' || value === 'drawer' || value === 'modal') {
        return value;
    }
    throw new DesktopSecurityError('Invalid IPC payload: "openMode" must be default, tab, drawer, or modal.');
}

function parseOpenRecordRequest(payload: RuntimeValue): WidgetOpenRecordRequest {
    if (!IsPlainObject(payload)) {
        throw new DesktopSecurityError('Invalid IPC payload: ShellRecordOpenRequested requires an object.');
    }
    const entityName = expectNonEmptyString(Reflect.get(payload, 'entityName'), 'entityName');
    const pkRaw = Reflect.get(payload, 'primaryKey');
    const openMode = parseOpenMode(Reflect.get(payload, 'openMode'));
    const primaryKey = parseRecordPrimaryKey(pkRaw);
    return {
        entityName,
        primaryKey,
        ...(openMode ? { openMode } : {}),
    };
}

function parseRecordPrimaryKey(
    pkRaw: RuntimeValue
): readonly WidgetRecordKeyField[] | Readonly<Record<string, string | number>> {
    if (Array.isArray(pkRaw)) {
        if (pkRaw.length === 0) {
            throw new DesktopSecurityError('Invalid IPC payload: "primaryKey" array must not be empty.');
        }
        return pkRaw.map((entry, idx) => {
            if (!IsPlainObject(entry)) {
                throw new DesktopSecurityError(`Invalid IPC payload: "primaryKey[${idx}]" must be an object.`);
            }
            const fieldName = expectNonEmptyString(Reflect.get(entry, 'fieldName'), `primaryKey[${idx}].fieldName`);
            const val = parseKeyScalar(Reflect.get(entry, 'value'), `primaryKey[${idx}].value`);
            return { fieldName, value: val };
        });
    }
    if (!IsPlainObject(pkRaw)) {
        throw new DesktopSecurityError('Invalid IPC payload: "primaryKey" must be a non-empty array or record.');
    }
    const entries = Object.entries(pkRaw);
    if (entries.length === 0) {
        throw new DesktopSecurityError('Invalid IPC payload: "primaryKey" record must not be empty.');
    }
    const record: Record<string, string | number> = {};
    for (const [key, val] of entries) {
        if (!IsNonEmptyString(key)) {
            throw new DesktopSecurityError('Invalid IPC payload: "primaryKey" field name must be non-empty.');
        }
        record[key] = parseKeyScalar(val, `primaryKey.${key}`);
    }
    return record;
}

function parseKeyScalar(value: RuntimeValue, label: string): string | number {
    if (typeof value === 'string' && value.trim().length > 0) {
        return value;
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
        return value;
    }
    throw new DesktopSecurityError(`Invalid IPC payload: "${label}" must be a non-empty string or finite number.`);
}

function parsePinMode(value: RuntimeValue): DesktopWidgetPinMode {
    if (value === 'wallpaper' || value === 'floating-hud') {
        return value;
    }
    throw new DesktopSecurityError('Invalid IPC payload: "PinMode" must be wallpaper or floating-hud.');
}

function parsePinnedWidgetConfig(payload: RuntimeValue): PinnedDesktopWidgetConfig {
    if (!IsPlainObject(payload)) {
        throw new DesktopSecurityError('Invalid IPC payload: WidgetPinDesktop requires an object.');
    }
    const surfaceKind = Reflect.get(payload, 'SurfaceKind');
    if (surfaceKind !== undefined && surfaceKind !== 'desktop-widget') {
        throw new DesktopSecurityError('Invalid IPC payload: "SurfaceKind" must be "desktop-widget".');
    }
    const settingsRaw = Reflect.get(payload, 'Settings');
    if (settingsRaw !== undefined && !IsJsonObject(settingsRaw)) {
        throw new DesktopSecurityError('Invalid IPC payload: "Settings" must be a plain JSON object.');
    }
    return {
        PlacementId: expectNonEmptyString(Reflect.get(payload, 'PlacementId'), 'PlacementId'),
        ComponentName: expectNonEmptyString(Reflect.get(payload, 'ComponentName'), 'ComponentName'),
        Title: expectNonEmptyString(Reflect.get(payload, 'Title'), 'Title'),
        SurfaceKind: 'desktop-widget',
        SizeClass: expectNonEmptyString(Reflect.get(payload, 'SizeClass'), 'SizeClass'),
        PinMode: parsePinMode(Reflect.get(payload, 'PinMode')),
        Bounds: parseBoundsOrThrow(Reflect.get(payload, 'Bounds'), 'Bounds'),
        ...(IsJsonObject(settingsRaw) ? { Settings: settingsRaw } : {}),
    };
}

function parseWidgetIntentPayload(payload: RuntimeValue): { IntentName: string; Payload: JsonObject } {
    if (!IsPlainObject(payload)) {
        throw new DesktopSecurityError('Invalid IPC payload: WidgetEmitIntent requires an object.');
    }
    const intentName = expectNonEmptyString(Reflect.get(payload, 'IntentName'), 'IntentName');
    const innerPayload = Reflect.get(payload, 'Payload');
    if (!IsJsonObject(innerPayload)) {
        throw new DesktopSecurityError('Invalid IPC payload: "Payload" must be a plain JSON object.');
    }
    return { IntentName: intentName, Payload: innerPayload };
}

function serializeShellAuthSession(session: ShellAuthSession): JsonObject {
    const out: JsonObject = {
        AccessToken: session.AccessToken,
        ExpiresAtEpochMs: session.ExpiresAtEpochMs,
        Provider: session.Provider,
    };
    if (session.Provider !== undefined) {
        out.Provider = session.Provider;
    }
    if (session.ServerUrl !== undefined) {
        out.ServerUrl = session.ServerUrl;
    }
    if (session.RefreshToken !== undefined) {
        out.RefreshToken = session.RefreshToken;
    }
    if (session.IdToken !== undefined) {
        out.IdToken = session.IdToken;
    }
    if (session.TokenType !== undefined) {
        out.TokenType = session.TokenType;
    }
    if (session.Scope !== undefined) {
        out.Scope = session.Scope;
    }
    if (session.UserId !== undefined) {
        out.UserId = session.UserId;
    }
    if (session.Email !== undefined) {
        out.Email = session.Email;
    }
    if (session.IssuedAtEpochMs !== undefined) {
        out.IssuedAtEpochMs = session.IssuedAtEpochMs;
    }
    return out;
}

function serializeUpdateSnapshot(snapshot: UpdateStateSnapshot): JsonObject {
    const out: JsonObject = {
        status: snapshot.status,
        currentVersion: snapshot.currentVersion,
    };
    if (snapshot.targetVersion !== undefined) {
        out.targetVersion = snapshot.targetVersion;
    }
    if (snapshot.minSupportedClientVersion !== undefined) {
        out.minSupportedClientVersion = snapshot.minSupportedClientVersion;
    }
    if (snapshot.releaseNotesUrl !== undefined) {
        out.releaseNotesUrl = snapshot.releaseNotesUrl;
    }
    if (snapshot.downloadProgress !== undefined) {
        out.downloadProgress = snapshot.downloadProgress;
    }
    if (snapshot.platform !== undefined) {
        out.platform = snapshot.platform;
    }
    if (snapshot.lastCheckedAt !== undefined) {
        out.lastCheckedAt = snapshot.lastCheckedAt;
    }
    if (snapshot.error !== undefined) {
        const errObj: JsonObject = {
            code: snapshot.error.code,
            message: snapshot.error.message,
            recoverable: snapshot.error.recoverable,
        };
        if (snapshot.error.timestamp !== undefined) {
            errObj.timestamp = snapshot.error.timestamp;
        }
        out.error = errObj;
    }
    return out;
}

function serializeNotificationDispatchResult(res: {
    readonly Delivered: boolean;
    readonly SuppressedReason?: 'unsupported' | 'do-not-disturb';
    readonly BadgeCount: number;
}): JsonObject {
    const out: JsonObject = {
        Delivered: res.Delivered,
        BadgeCount: res.BadgeCount,
    };
    if (res.SuppressedReason !== undefined) {
        out.SuppressedReason = res.SuppressedReason;
    }
    return out;
}

function serializeNotificationActionEvent(event: DesktopNotificationActionEvent): JsonObject {
    const out: JsonObject = {};
    if (event.Tag !== undefined) {
        out.Tag = event.Tag;
    }
    if (event.ActionIndex !== undefined) {
        out.ActionIndex = event.ActionIndex;
    }
    if (event.DeepLinkUrl !== undefined) {
        out.DeepLinkUrl = event.DeepLinkUrl;
    }
    if (event.ActionItem !== undefined) {
        const itemObj: JsonObject = { Label: event.ActionItem.Label };
        if (event.ActionItem.DeepLinkUrl !== undefined) {
            itemObj.DeepLinkUrl = event.ActionItem.DeepLinkUrl;
        }
        if (event.ActionItem.ActionId !== undefined) {
            itemObj.ActionId = event.ActionItem.ActionId;
        }
        out.ActionItem = itemObj;
    }
    return out;
}

/** Ensures every JSON array field helper remains strongly typed if needed by callers. */
export function EnsureJsonArray(values: readonly JsonValue[]): JsonArray {
    return [...values];
}
