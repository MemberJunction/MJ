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
    SupportPermissionLadder,
    type ControlAuditLogEntry,
    type ControlLease,
    type ControlLeaseRequest,
    type ControlLeaseTransitionReason,
    type SupportPermissionLevel,
} from '@memberjunction/ai-control-security-core';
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
    type DesktopCaptureSourceDescriptor,
    type DesktopMediaPermissionKind,
    type DesktopSystemPreferencesPane,
    type DisplayBounds,
    type ElectronBrowserWindow,
    type ElectronIpcInvokeContext,
    type ElectronIpcMainHost,
} from '../contracts/electron-host.js';
import {
    DESKTOP_IPC_CHANNELS,
    DesktopSecurityError,
    NormalizeShellOrigin,
    ValidateIpcChannel,
    ValidateTearOffRelativePath,
    type DesktopIpcChannel,
    type DesktopShellMenuAction,
    type DesktopTitleBarOverlayTheme,
} from '../preload/desktop-preload-bridge.js';
import {
    SerializeControlAuditEntry,
    SerializeControlLease,
    SerializeDesktopControlActionResult,
    SerializeDesktopControlState,
    type DesktopControlHostManager,
} from '../control/desktop-control-host-manager.js';
import type {
    DesktopControlActionRequest,
    DesktopControlStateSnapshot,
    DesktopMouseButton,
} from '../control/desktop-control-contracts.js';
import {
    SerializeWorkspaceEntry,
    type DesktopAppShell,
    type DesktopNavigationState,
    type QuickSummonSubmitPayload,
    type TearOffDashboardOptions,
} from './desktop-app-shell.js';
import {
    SerializeCompanionSummaryState,
    SerializeRealtimeMiniBarState,
    type CompanionBrandLogos,
    type CompanionRecentItem,
    type DesktopCompanionSummaryState,
    type DesktopRealtimeMiniBarController,
    type RealtimeMiniBarActionType,
    type RealtimeMiniBarConnectionStatus,
    type RealtimeMiniBarState,
} from './desktop-companion-windows.js';
import { IsSafeDesktopLogoUrl } from './desktop-runtime-policy.js';
import type {
    DesktopDisplayPickerDismissedPayload,
    DesktopDisplayPickerRequestPayload,
    DesktopMediaPermissionsManager,
} from './desktop-media-permissions.js';
import type { DesktopNotetakerController, DesktopNotetakerStateSnapshot } from './notetaker-capture-controller.js';
import {
    MJ_DEEP_LINK_SCHEME,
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
import { ValidateWorkspaceExplorerUrl } from './workspace-registry.js';

const BUNDLED_SHELL_ORIGIN = 'app://mj-shell';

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
    DESKTOP_IPC_CHANNELS.NotifyOpenOSSettings,
    DESKTOP_IPC_CHANNELS.NotifyGetResidentSettings,
    DESKTOP_IPC_CHANNELS.NotifySetResidentSettings,
    DESKTOP_IPC_CHANNELS.DeepLinkOpenExternal,
    DESKTOP_IPC_CHANNELS.ShellNavigate,
    DESKTOP_IPC_CHANNELS.ShellTearOffDashboard,
    DESKTOP_IPC_CHANNELS.ShellRecordOpenRequested,
    DESKTOP_IPC_CHANNELS.ShellHandshake,
    DESKTOP_IPC_CHANNELS.ShellTearOffUrl,
    DESKTOP_IPC_CHANNELS.ShellSetTitleBarOverlayTheme,
    DESKTOP_IPC_CHANNELS.ShellSwitchWorkspace,
    DESKTOP_IPC_CHANNELS.ShellConnectWorkspace,
    DESKTOP_IPC_CHANNELS.ShellManageWorkspaces,
    DESKTOP_IPC_CHANNELS.ShellListWorkspaces,
    DESKTOP_IPC_CHANNELS.ShellRemoveWorkspace,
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
    DESKTOP_IPC_CHANNELS.MediaGetPermissionStatus,
    DESKTOP_IPC_CHANNELS.MediaGetAllPermissions,
    DESKTOP_IPC_CHANNELS.MediaAskPermission,
    DESKTOP_IPC_CHANNELS.MediaOpenSystemPreferences,
    DESKTOP_IPC_CHANNELS.MediaListDisplaySources,
    DESKTOP_IPC_CHANNELS.MediaSelectDisplaySource,
    DESKTOP_IPC_CHANNELS.MediaCancelDisplaySelection,
    DESKTOP_IPC_CHANNELS.CompanionToggleQuickSummon,
    DESKTOP_IPC_CHANNELS.CompanionHideQuickSummon,
    DESKTOP_IPC_CHANNELS.CompanionSubmitQuickSummon,
    DESKTOP_IPC_CHANNELS.CompanionStartVoiceCall,
    DESKTOP_IPC_CHANNELS.CompanionGetState,
    DESKTOP_IPC_CHANNELS.CompanionUpdateSummary,
    DESKTOP_IPC_CHANNELS.CompanionShowMiniBar,
    DESKTOP_IPC_CHANNELS.CompanionHideMiniBar,
    DESKTOP_IPC_CHANNELS.CompanionUpdateMiniBarState,
    DESKTOP_IPC_CHANNELS.CompanionMiniBarAction,
    DESKTOP_IPC_CHANNELS.CompanionMarkNotificationRead,
    DESKTOP_IPC_CHANNELS.CompanionQuitApp,
    DESKTOP_IPC_CHANNELS.ControlGetState,
    DESKTOP_IPC_CHANNELS.ControlRequestLease,
    DESKTOP_IPC_CHANNELS.ControlRespondConsent,
    DESKTOP_IPC_CHANNELS.ControlPause,
    DESKTOP_IPC_CHANNELS.ControlResume,
    DESKTOP_IPC_CHANNELS.ControlStop,
    DESKTOP_IPC_CHANNELS.ControlCheckAccessibility,
    DESKTOP_IPC_CHANNELS.ControlRequestAccessibility,
    DESKTOP_IPC_CHANNELS.ControlGetAuditLog,
    DESKTOP_IPC_CHANNELS.ControlFlushAuditBuffer,
    DESKTOP_IPC_CHANNELS.ControlExecuteAction,
    DESKTOP_IPC_CHANNELS.ControlSetScreenShareState,
]);

/** Allowlisted main-to-renderer event push channels emitted to trusted desktop windows. */
export const DESKTOP_EVENT_IPC_CHANNELS: readonly DesktopIpcChannel[] = Object.freeze([
    DESKTOP_IPC_CHANNELS.AuthSessionChanged,
    DESKTOP_IPC_CHANNELS.UpdateStateChanged,
    DESKTOP_IPC_CHANNELS.NotifyActionClicked,
    DESKTOP_IPC_CHANNELS.DeepLinkReceived,
    DESKTOP_IPC_CHANNELS.ShellNavigateEvent,
    DESKTOP_IPC_CHANNELS.ShellMenuAction,
    DESKTOP_IPC_CHANNELS.NotetakerStateChanged,
    DESKTOP_IPC_CHANNELS.MediaDisplayPickerRequested,
    DESKTOP_IPC_CHANNELS.MediaDisplayPickerDismissed,
    DESKTOP_IPC_CHANNELS.CompanionMiniBarStateChanged,
    DESKTOP_IPC_CHANNELS.CompanionMiniBarActionEvent,
    DESKTOP_IPC_CHANNELS.CompanionQuickSummonEvent,
    DESKTOP_IPC_CHANNELS.CompanionStateChanged,
    DESKTOP_IPC_CHANNELS.CompanionNotificationActionEvent,
    DESKTOP_IPC_CHANNELS.ControlStateChanged,
    DESKTOP_IPC_CHANNELS.ControlConsentRequested,
    DESKTOP_IPC_CHANNELS.ControlAuditEntryEmitted,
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
    readonly MiniBarController?: DesktopRealtimeMiniBarController;
    readonly MediaPermissionsManager?: DesktopMediaPermissionsManager;
    readonly ControlManager?: DesktopControlHostManager;
    /** Whether opt-in OS desktop control is enabled for this brand build (Decision D1 default: `false`). */
    readonly DesktopControlEnabled?: boolean;
    readonly NotetakerController?: DesktopNotetakerController;
    /** Optional standalone consent dialog window (external `--url` launches). */
    readonly GetConsentWindow?: () => ElectronBrowserWindow | null;
    /** Optional standalone screen-picker window ID resolver (connected remote Explorer launches). */
    readonly GetStandaloneScreenPickerWindowId?: () => number | null;
    /** Optional main-process handler connecting & discovering a workspace URL against brand policy. */
    readonly OnConnectWorkspace?: (rawUrl: string) => Promise<JsonObject>;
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
    EmitShellMenuAction(action: DesktopShellMenuAction): void;
    EmitNotetakerStateChanged(snapshot: DesktopNotetakerStateSnapshot): void;
    EmitDisplayPickerRequested(request: DesktopDisplayPickerRequestPayload): void;
    EmitDisplayPickerDismissed(event: DesktopDisplayPickerDismissedPayload): void;
    EmitMiniBarStateChanged(state: RealtimeMiniBarState): void;
    EmitMiniBarAction(action: RealtimeMiniBarActionType): void;
    EmitCompanionStateChanged(summary: DesktopCompanionSummaryState): void;
    EmitControlStateChanged(snapshot: DesktopControlStateSnapshot): void;
    EmitControlConsentRequested(lease: ControlLease): void;
    EmitControlAuditEntry(entry: ControlAuditLogEntry): void;
    Dispose(): void;
}

/**
 * Registers strongly typed handlers for every channel in {@link DESKTOP_IPC_CHANNELS} on
 * `options.IpcMain`, enforcing strict payload validation, fail-closed unknown channel rejection,
 * live main-to-renderer event forwarding, and clean `Dispose()` unregistration.
 */
export function RegisterDesktopIpcHandlers(options: DesktopIpcRouterOptions): DesktopIpcRouterHandle {
    const handlers = buildInvokeHandlerMap(options);
    const broadcast =
        options.BroadcastToWindows ??
        ((ch, payload) =>
            broadcastToShellWindows(
                options.AppShell,
                ch,
                payload,
                options.GetConsentWindow?.() ?? null,
                options.PinnedWidgetsManager
            ));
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

    const activeDeepLinkScheme = options.DeepLinkRouter.ProtocolScheme || MJ_DEEP_LINK_SCHEME;
    const emitDeepLinkReceived = (url: string): void => {
        if (disposed) {
            return;
        }
        const parsed = ParseMjDeepLink(url, [activeDeepLinkScheme]);
        if (!parsed) {
            throw new DesktopSecurityError(`Rejected invalid ${activeDeepLinkScheme}:// deep link broadcast "${url}".`);
        }
        if (parsed.Kind === 'auth') {
            throw new DesktopSecurityError(
                `Refused to broadcast sensitive ${activeDeepLinkScheme}://auth/callback URL containing OAuth credentials to renderer windows.`
            );
        }
        broadcast(DESKTOP_IPC_CHANNELS.DeepLinkReceived, parsed.RawUrl);
    };

    const emitShellMenuAction = (action: DesktopShellMenuAction): void => {
        if (!disposed) {
            broadcast(DESKTOP_IPC_CHANNELS.ShellMenuAction, action);
        }
    };

    const emitNotetakerStateChanged = (snapshot: DesktopNotetakerStateSnapshot): void => {
        if (disposed) {
            return;
        }
        const redactedPayload: JsonObject = {
            Status: snapshot.Status,
            SessionId: snapshot.SessionId,
            Title: snapshot.Title,
            ElapsedMs: snapshot.ElapsedMs,
            ShardsUploaded: snapshot.ShardsUploaded,
            ScratchpadHudVisible: snapshot.ScratchpadHudVisible,
            AnchorCount: snapshot.AnchorCount,
        };
        const fullPayload: JsonObject = {
            ...redactedPayload,
            Anchors: snapshot.Anchors.map((a) => ({
                AnchorId: a.AnchorId,
                NoteLine: a.NoteLine,
                RecordingOffsetMs: a.RecordingOffsetMs,
                AnchoredAtIso: a.AnchoredAtIso,
            })),
        };
        if (options.BroadcastToWindows) {
            const localOnly =
                options.AppShell.ActiveWorkspaceOrigin === null && options.AppShell.MainWindowOrigin === null;
            options.BroadcastToWindows(
                DESKTOP_IPC_CHANNELS.NotetakerStateChanged,
                localOnly ? fullPayload : redactedPayload
            );
            return;
        }
        broadcastNotetakerStateToShellWindows(
            options.AppShell,
            fullPayload,
            redactedPayload,
            options.GetConsentWindow?.() ?? null,
            options.PinnedWidgetsManager
        );
    };

    const emitDisplayPickerRequested = (request: DesktopDisplayPickerRequestPayload): void => {
        if (disposed) {
            return;
        }
        const payload: JsonObject = {
            RequestId: request.RequestId,
            AudioRequested: request.AudioRequested,
            Sources: request.Sources.map(serializeCaptureSourceDescriptor),
        };
        const mainWin = options.AppShell.MainWindow;
        if (mainWin) {
            mainWin.Show();
            mainWin.Focus();
            mainWin.Send(DESKTOP_IPC_CHANNELS.MediaDisplayPickerRequested, payload);
            return;
        }
        void options.AppShell.EnsureMainWindow().then((win) => {
            if (!disposed && !win.IsDestroyed()) {
                win.Send(DESKTOP_IPC_CHANNELS.MediaDisplayPickerRequested, payload);
            }
        });
    };

    const emitDisplayPickerDismissed = (event: DesktopDisplayPickerDismissedPayload): void => {
        if (!disposed) {
            broadcast(DESKTOP_IPC_CHANNELS.MediaDisplayPickerDismissed, {
                RequestId: event.RequestId,
                Reason: event.Reason,
            });
        }
    };

    const emitMiniBarStateChanged = (state: RealtimeMiniBarState): void => {
        if (!disposed) {
            broadcast(DESKTOP_IPC_CHANNELS.CompanionMiniBarStateChanged, SerializeRealtimeMiniBarState(state));
        }
    };

    const emitMiniBarAction = (action: RealtimeMiniBarActionType): void => {
        if (!disposed) {
            broadcast(DESKTOP_IPC_CHANNELS.CompanionMiniBarActionEvent, action);
        }
    };

    const emitCompanionStateChanged = (summary: DesktopCompanionSummaryState): void => {
        if (!disposed) {
            broadcast(DESKTOP_IPC_CHANNELS.CompanionStateChanged, SerializeCompanionSummaryState(summary));
        }
    };

    const emitControlStateChanged = (snapshot: DesktopControlStateSnapshot): void => {
        if (!disposed) {
            broadcast(DESKTOP_IPC_CHANNELS.ControlStateChanged, SerializeDesktopControlState(snapshot));
        }
    };

    const emitControlConsentRequested = (lease: ControlLease): void => {
        if (disposed) {
            return;
        }
        const payload = SerializeControlLease(lease);
        const mainWin = options.AppShell.MainWindow;
        if (mainWin && !mainWin.IsDestroyed()) {
            mainWin.Show();
            mainWin.Focus();
            mainWin.Send(DESKTOP_IPC_CHANNELS.ControlConsentRequested, payload);
            return;
        }
        broadcast(DESKTOP_IPC_CHANNELS.ControlConsentRequested, payload);
    };

    const emitControlAuditEntry = (entry: ControlAuditLogEntry): void => {
        if (!disposed) {
            broadcast(DESKTOP_IPC_CHANNELS.ControlAuditEntryEmitted, SerializeControlAuditEntry(entry));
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
        EmitShellMenuAction: emitShellMenuAction,
        EmitNotetakerStateChanged: emitNotetakerStateChanged,
        EmitDisplayPickerRequested: emitDisplayPickerRequested,
        EmitDisplayPickerDismissed: emitDisplayPickerDismissed,
        EmitMiniBarStateChanged: emitMiniBarStateChanged,
        EmitMiniBarAction: emitMiniBarAction,
        EmitCompanionStateChanged: emitCompanionStateChanged,
        EmitControlStateChanged: emitControlStateChanged,
        EmitControlConsentRequested: emitControlConsentRequested,
        EmitControlAuditEntry: emitControlAuditEntry,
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
        const scopeKey = options.AppShell.ActiveWorkspacePartitionId;
        const session = await options.AuthAdapter.GetSession(scopeKey);
        return session ? serializeShellAuthSession(session) : null;
    });
    handlers.set(DESKTOP_IPC_CHANNELS.AuthSaveSession, async (payload) => {
        const scopeKey = options.AppShell.ActiveWorkspacePartitionId;
        await options.AuthAdapter.SaveSession(parseAuthSessionPayload(payload), scopeKey);
        void options.ControlManager?.FlushPendingAuditEntries();
    });
    handlers.set(DESKTOP_IPC_CHANNELS.AuthClearSession, async (payload) => {
        assertEmptyPayload(payload, DESKTOP_IPC_CHANNELS.AuthClearSession);
        const scopeKey = options.AppShell.ActiveWorkspacePartitionId;
        await options.AuthAdapter.ClearSession(scopeKey);
        await options.AppShell.ClearActiveWorkspaceStorage();
    });
    handlers.set(DESKTOP_IPC_CHANNELS.AuthHasSession, async (payload) => {
        assertEmptyPayload(payload, DESKTOP_IPC_CHANNELS.AuthHasSession);
        const scopeKey = options.AppShell.ActiveWorkspacePartitionId;
        return options.AuthAdapter.IsAuthenticated(scopeKey);
    });
    handlers.set(DESKTOP_IPC_CHANNELS.AuthStartPkceLogin, async (payload) => {
        const req = parsePkceStartPayload(payload);
        const scopeKey = options.AppShell.ActiveWorkspacePartitionId;
        const started = await options.AuthAdapter.BeginInteractivePkceLogin(req, scopeKey);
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
        const scheme = options.DeepLinkRouter.ProtocolScheme || MJ_DEEP_LINK_SCHEME;
        const res = options.NotificationManager.ShowNotification(parseNotificationInput(payload, scheme));
        return serializeNotificationDispatchResult(res);
    });
    handlers.set(DESKTOP_IPC_CHANNELS.NotifySetBadge, (payload) => {
        const count = options.NotificationManager.SetBadgeCount(parseNonNegativeInteger(payload, 'BadgeCount'));
        options.TrayController?.SetUnreadCount(count);
        options.AppShell.UpdateTaskbarBadge(count);
        return count;
    });
    handlers.set(DESKTOP_IPC_CHANNELS.NotifyOpenOSSettings, async (payload, context) => {
        assertBundledShellSender(context, DESKTOP_IPC_CHANNELS.NotifyOpenOSSettings);
        assertEmptyPayload(payload, DESKTOP_IPC_CHANNELS.NotifyOpenOSSettings);
        if (!options.MediaPermissionsManager) {
            return false;
        }
        return options.MediaPermissionsManager.OpenSystemPreferences('notifications');
    });
    handlers.set(DESKTOP_IPC_CHANNELS.NotifyGetResidentSettings, (payload, context) => {
        assertBundledShellSender(context, DESKTOP_IPC_CHANNELS.NotifyGetResidentSettings);
        assertEmptyPayload(payload, DESKTOP_IPC_CHANNELS.NotifyGetResidentSettings);
        const settings = options.AppShell.GetResidentSettings();
        return {
            KeepRunningInBackground: settings.KeepRunningInBackground,
            LaunchAtLogin: settings.LaunchAtLogin,
            WindowsTrayNoticeShown: settings.WindowsTrayNoticeShown,
            PausedUntilIso: settings.PausedUntilIso,
        };
    });
    handlers.set(DESKTOP_IPC_CHANNELS.NotifySetResidentSettings, async (payload, context) => {
        assertBundledShellSender(context, DESKTOP_IPC_CHANNELS.NotifySetResidentSettings);
        if (!IsPlainObject(payload)) {
            throw new DesktopSecurityError('Invalid IPC payload: NotifySetResidentSettings requires an object.');
        }
        const keepRunning = expectOptionalBoolean(payload, 'KeepRunningInBackground', 'KeepRunningInBackground');
        const launchAtLogin = expectOptionalBoolean(payload, 'LaunchAtLogin', 'LaunchAtLogin');
        const rawPausedUntil = Reflect.get(payload, 'PausedUntilIso');
        let pausedUntilIso: string | null | undefined;
        if (rawPausedUntil === null) {
            pausedUntilIso = null;
        } else if (typeof rawPausedUntil === 'string') {
            const trimmed = rawPausedUntil.trim();
            if (!trimmed) {
                pausedUntilIso = null;
            } else {
                const parsedMs = Date.parse(trimmed);
                if (!Number.isFinite(parsedMs) || !/^\d{4}-\d{2}-\d{2}T/.test(trimmed)) {
                    throw new DesktopSecurityError(
                        'Invalid IPC payload: "PausedUntilIso" must be a valid ISO-8601 timestamp or null.'
                    );
                }
                pausedUntilIso = new Date(parsedMs).toISOString();
            }
        } else if (rawPausedUntil !== undefined) {
            throw new DesktopSecurityError('Invalid IPC payload: "PausedUntilIso" must be an ISO string or null.');
        }
        const updated = await options.AppShell.SetResidentSettings({
            ...(keepRunning !== undefined ? { KeepRunningInBackground: keepRunning } : {}),
            ...(launchAtLogin !== undefined ? { LaunchAtLogin: launchAtLogin } : {}),
            ...(pausedUntilIso !== undefined ? { PausedUntilIso: pausedUntilIso } : {}),
        });
        return {
            KeepRunningInBackground: updated.KeepRunningInBackground,
            LaunchAtLogin: updated.LaunchAtLogin,
            WindowsTrayNoticeShown: updated.WindowsTrayNoticeShown,
            PausedUntilIso: updated.PausedUntilIso,
        };
    });

    handlers.set(DESKTOP_IPC_CHANNELS.DeepLinkOpenExternal, async (payload) => {
        const url = expectNonEmptyString(payload, 'ExternalUrl');
        return options.DeepLinkRouter.OpenExternalSafeUrl(url);
    });

    handlers.set(DESKTOP_IPC_CHANNELS.ShellNavigate, async (payload, context) => {
        const navState = parseNavigationState(payload);
        const isFromMainWindow =
            context?.SenderWindowId !== undefined &&
            options.AppShell.MainWindow !== null &&
            context.SenderWindowId === options.AppShell.MainWindow.Id;
        await options.AppShell.NavigateMain(navState, { SkipMainWindowEmit: isFromMainWindow });
    });
    handlers.set(DESKTOP_IPC_CHANNELS.ShellTearOffDashboard, async (payload) => {
        const parsed = parseTearOffDashboardPayload(payload);
        const win = await options.AppShell.TearOffDashboard(parsed.DashboardId, parsed.Options);
        return win.Id;
    });
    handlers.set(DESKTOP_IPC_CHANNELS.ShellRecordOpenRequested, async (payload) => {
        await options.AppShell.OpenRecord(parseOpenRecordRequest(payload));
    });
    handlers.set(DESKTOP_IPC_CHANNELS.ShellHandshake, (payload) => {
        const info = parseOptionalHandshakeInfo(payload);
        return options.AppShell.RecordHandshake(info);
    });
    handlers.set(DESKTOP_IPC_CHANNELS.ShellTearOffUrl, async (payload) => {
        const parsed = parseTearOffUrlPayload(payload);
        return options.AppShell.TearOffUrl(parsed.RelativePath, parsed.Title);
    });
    handlers.set(DESKTOP_IPC_CHANNELS.ShellSetTitleBarOverlayTheme, (payload, context) => {
        const theme = parseTitleBarOverlayThemePayload(payload);
        return options.AppShell.SetTitleBarOverlayTheme(theme, context?.SenderWindowId);
    });
    handlers.set(DESKTOP_IPC_CHANNELS.ShellSwitchWorkspace, async (payload) => {
        const workspaceId = parseOptionalWorkspaceIdPayload(payload, DESKTOP_IPC_CHANNELS.ShellSwitchWorkspace);
        return options.AppShell.SwitchWorkspace(workspaceId);
    });
    handlers.set(DESKTOP_IPC_CHANNELS.ShellConnectWorkspace, async (payload, context) => {
        assertConnectWorkspaceSender(context, DESKTOP_IPC_CHANNELS.ShellConnectWorkspace);
        const rawUrl = parseConnectWorkspaceUrlPayload(payload);
        if (options.OnConnectWorkspace) {
            return options.OnConnectWorkspace(rawUrl);
        }
        const validation = ValidateWorkspaceExplorerUrl(rawUrl);
        if (!validation.Valid) {
            return { Success: false, Error: validation.Reason };
        }
        try {
            const entry = await options.AppShell.ConnectToWorkspace(validation.Url);
            return {
                Success: true,
                Workspace: SerializeWorkspaceEntry(entry, entry.Id),
            };
        } catch (err) {
            const message = err instanceof Error ? err.message : 'Failed to connect to workspace.';
            return { Success: false, Error: message };
        }
    });
    handlers.set(DESKTOP_IPC_CHANNELS.ShellManageWorkspaces, async (payload) => {
        assertEmptyPayload(payload, DESKTOP_IPC_CHANNELS.ShellManageWorkspaces);
        return options.AppShell.ManageWorkspaces();
    });
    handlers.set(DESKTOP_IPC_CHANNELS.ShellListWorkspaces, (payload) => {
        assertEmptyPayload(payload, DESKTOP_IPC_CHANNELS.ShellListWorkspaces);
        return EnsureJsonArray(options.AppShell.ListWorkspaces());
    });
    handlers.set(DESKTOP_IPC_CHANNELS.ShellRemoveWorkspace, async (payload) => {
        const workspaceId = parseRequiredWorkspaceIdPayload(payload);
        return options.AppShell.RemoveWorkspace(workspaceId);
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

    handlers.set(DESKTOP_IPC_CHANNELS.NotetakerGetState, async (payload, context) => {
        assertEmptyPayload(payload, DESKTOP_IPC_CHANNELS.NotetakerGetState);
        const includeAnchors = shouldIncludeNotetakerAnchorsForInvoke(options, context);
        if (!options.NotetakerController) {
            return {
                Status: 'idle',
                SessionId: null,
                ScratchpadHudVisible: false,
                AnchorCount: 0,
                ...(includeAnchors ? { Anchors: [] } : {}),
            };
        }
        await options.NotetakerController.LoadPersistedAnchors();
        return options.NotetakerController.GetSerializableState({ IncludeAnchors: includeAnchors });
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
    handlers.set(DESKTOP_IPC_CHANNELS.NotetakerStopCapture, async (payload, context) => {
        assertEmptyPayload(payload, DESKTOP_IPC_CHANNELS.NotetakerStopCapture);
        if (!options.NotetakerController) {
            throw new DesktopSecurityError('NotetakerController is not configured on this desktop shell.');
        }
        await options.NotetakerController.StopCapture();
        const includeAnchors = shouldIncludeNotetakerAnchorsForInvoke(options, context);
        return options.NotetakerController.GetSerializableState({ IncludeAnchors: includeAnchors });
    });

    registerMediaIpcHandlers(handlers, options);
    registerCompanionIpcHandlers(handlers, options);
    registerControlIpcHandlers(handlers, options);

    return handlers;
}

function registerMediaIpcHandlers(
    handlers: Map<DesktopIpcChannel, DesktopIpcInvokeHandler>,
    options: DesktopIpcRouterOptions
): void {
    handlers.set(DESKTOP_IPC_CHANNELS.MediaGetPermissionStatus, (payload) => {
        const kind = parseMediaPermissionKind(payload);
        return options.MediaPermissionsManager?.GetMediaAccessStatus(kind) ?? 'unknown';
    });
    handlers.set(DESKTOP_IPC_CHANNELS.MediaGetAllPermissions, (payload) => {
        assertEmptyPayload(payload, DESKTOP_IPC_CHANNELS.MediaGetAllPermissions);
        const snap = options.MediaPermissionsManager?.GetAllMediaPermissions();
        return snap
            ? {
                  Platform: snap.Platform,
                  Microphone: snap.Microphone,
                  Camera: snap.Camera,
                  Screen: snap.Screen,
              }
            : { Platform: 'linux', Microphone: 'unknown', Camera: 'unknown', Screen: 'unknown' };
    });
    handlers.set(DESKTOP_IPC_CHANNELS.MediaAskPermission, async (payload) => {
        const kind = parseAskMediaPermissionKind(payload);
        if (!options.MediaPermissionsManager) {
            return false;
        }
        return options.MediaPermissionsManager.AskForMediaAccess(kind);
    });
    handlers.set(DESKTOP_IPC_CHANNELS.MediaOpenSystemPreferences, async (payload) => {
        const pane = parseSystemPreferencesPane(payload);
        if (!options.MediaPermissionsManager) {
            return false;
        }
        return options.MediaPermissionsManager.OpenSystemPreferences(pane);
    });
    handlers.set(DESKTOP_IPC_CHANNELS.MediaListDisplaySources, async (payload) => {
        assertEmptyPayload(payload, DESKTOP_IPC_CHANNELS.MediaListDisplaySources);
        if (!options.MediaPermissionsManager) {
            return [];
        }
        const sources = await options.MediaPermissionsManager.ListDisplaySources();
        return sources.map(serializeCaptureSourceDescriptor);
    });
    handlers.set(DESKTOP_IPC_CHANNELS.MediaSelectDisplaySource, async (payload, context) => {
        assertDisplayPickerSender(options, context, DESKTOP_IPC_CHANNELS.MediaSelectDisplaySource);
        if (!options.MediaPermissionsManager) {
            throw new DesktopSecurityError('MediaPermissionsManager is not configured on this desktop shell.');
        }
        const parsed = parseSelectDisplaySourcePayload(payload);
        const selected = options.MediaPermissionsManager.ResolveDisplaySelection(
            parsed.RequestId,
            parsed.SourceId,
            parsed.IncludeAudio
        );
        if (selected && parsed.AllowControl && options.DesktopControlEnabled === true && options.ControlManager) {
            // G10: quick desktop control is only permitted for a verified whole-screen source with bound display geometry.
            const isScreenSource = parsed.SourceId.startsWith('screen:');
            if (isScreenSource) {
                await options.ControlManager.SetScreenShareActive(true);
                await options.ControlManager.GrantQuickControlFromPicker({
                    SessionId: parsed.RequestId,
                });
            }
        }
        return selected;
    });
    handlers.set(DESKTOP_IPC_CHANNELS.MediaCancelDisplaySelection, (payload, context) => {
        assertDisplayPickerSender(options, context, DESKTOP_IPC_CHANNELS.MediaCancelDisplaySelection);
        const requestId = expectNonEmptyString(payload, 'RequestId');
        return options.MediaPermissionsManager?.CancelDisplaySelection(requestId) ?? false;
    });
}

function registerCompanionIpcHandlers(
    handlers: Map<DesktopIpcChannel, DesktopIpcInvokeHandler>,
    options: DesktopIpcRouterOptions
): void {
    const broadcast =
        options.BroadcastToWindows ??
        ((ch, payload) =>
            broadcastToShellWindows(
                options.AppShell,
                ch,
                payload,
                options.GetConsentWindow?.() ?? null,
                options.PinnedWidgetsManager
            ));

    handlers.set(DESKTOP_IPC_CHANNELS.CompanionToggleQuickSummon, async (payload) => {
        const voiceActive =
            IsPlainObject(payload) && typeof Reflect.get(payload, 'VoiceSessionActive') === 'boolean'
                ? Boolean(Reflect.get(payload, 'VoiceSessionActive'))
                : false;
        const win = await options.AppShell.ToggleQuickSummon(voiceActive);
        return win.IsVisible();
    });
    handlers.set(DESKTOP_IPC_CHANNELS.CompanionHideQuickSummon, (payload) => {
        assertEmptyPayload(payload, DESKTOP_IPC_CHANNELS.CompanionHideQuickSummon);
        options.AppShell.HideQuickSummon();
    });
    handlers.set(DESKTOP_IPC_CHANNELS.CompanionSubmitQuickSummon, async (payload) => {
        await options.AppShell.SubmitQuickSummon(parseQuickSummonSubmitPayload(payload));
    });
    handlers.set(DESKTOP_IPC_CHANNELS.CompanionStartVoiceCall, async (payload) => {
        const parsed = parseStartVoiceCallPayload(payload);
        await options.AppShell.StartVoiceCall(parsed);
    });
    handlers.set(DESKTOP_IPC_CHANNELS.CompanionGetState, (payload) => {
        assertEmptyPayload(payload, DESKTOP_IPC_CHANNELS.CompanionGetState);
        const summary = options.MiniBarController?.CompanionSummary;
        const miniBar = options.MiniBarController?.CurrentState;
        return {
            ...(summary ? { Summary: SerializeCompanionSummaryState(summary) } : {}),
            ...(miniBar ? { MiniBar: SerializeRealtimeMiniBarState(miniBar) } : {}),
            UnreadBadgeCount: options.NotificationManager.UnreadBadgeCount,
        };
    });
    handlers.set(DESKTOP_IPC_CHANNELS.CompanionUpdateSummary, (payload) => {
        const patch = parseCompanionSummaryPatch(payload);
        if (!options.MiniBarController) {
            return {};
        }
        const updated = options.MiniBarController.UpdateCompanionSummary(patch);
        options.TrayController?.SetInboxAvailable(updated.InboxAvailable !== false);
        if (patch.UnreadNotificationCount !== undefined) {
            options.NotificationManager.SetBadgeCount(updated.UnreadNotificationCount);
            options.TrayController?.SetUnreadCount(updated.UnreadNotificationCount);
            options.AppShell.UpdateTaskbarBadge(updated.UnreadNotificationCount);
        }
        const serialized = SerializeCompanionSummaryState(updated);
        broadcast(DESKTOP_IPC_CHANNELS.CompanionStateChanged, serialized);
        return serialized;
    });
    handlers.set(DESKTOP_IPC_CHANNELS.CompanionShowMiniBar, async (payload) => {
        if (!options.MiniBarController) {
            throw new DesktopSecurityError('MiniBarController is not configured on this desktop shell.');
        }
        const patch = parseMiniBarStatePatch(payload);
        await options.MiniBarController.Show(patch);
        return SerializeRealtimeMiniBarState(options.MiniBarController.CurrentState);
    });
    handlers.set(DESKTOP_IPC_CHANNELS.CompanionHideMiniBar, (payload) => {
        assertEmptyPayload(payload, DESKTOP_IPC_CHANNELS.CompanionHideMiniBar);
        options.MiniBarController?.Hide();
    });
    handlers.set(DESKTOP_IPC_CHANNELS.CompanionUpdateMiniBarState, async (payload) => {
        if (!options.MiniBarController) {
            throw new DesktopSecurityError('MiniBarController is not configured on this desktop shell.');
        }
        const patch = parseMiniBarStatePatch(payload);
        const updated = await options.MiniBarController.UpdateState(patch);
        return SerializeRealtimeMiniBarState(updated);
    });
    handlers.set(DESKTOP_IPC_CHANNELS.CompanionMiniBarAction, async (payload) => {
        if (!options.MiniBarController) {
            throw new DesktopSecurityError('MiniBarController is not configured on this desktop shell.');
        }
        const action = parseMiniBarAction(payload);
        const updated = await options.MiniBarController.DispatchAction(action);
        return SerializeRealtimeMiniBarState(updated);
    });
    handlers.set(DESKTOP_IPC_CHANNELS.CompanionMarkNotificationRead, (payload, context) => {
        assertBundledShellSender(context, DESKTOP_IPC_CHANNELS.CompanionMarkNotificationRead);
        if (!IsPlainObject(payload)) {
            throw new DesktopSecurityError('Invalid IPC payload: CompanionMarkNotificationRead requires an object.');
        }
        const notificationId = expectNonEmptyString(Reflect.get(payload, 'NotificationId'), 'NotificationId');
        const actionPayload: JsonObject = {
            Action: 'mark-read',
            NotificationId: notificationId,
        };
        // Route strictly to the primary Explorer window so tear-off/secondary windows do not issue duplicate Saves (Opus N1).
        const mainWin = options.AppShell.MainWindow;
        if (mainWin && !mainWin.IsDestroyed()) {
            mainWin.Send(DESKTOP_IPC_CHANNELS.CompanionNotificationActionEvent, actionPayload);
        }
        return true;
    });
    handlers.set(DESKTOP_IPC_CHANNELS.CompanionQuitApp, (payload) => {
        assertEmptyPayload(payload, DESKTOP_IPC_CHANNELS.CompanionQuitApp);
        options.AppShell.QuitApp();
    });
}

function assertDesktopControlEnabled(options: DesktopIpcRouterOptions, channel: DesktopIpcChannel): void {
    if (options.DesktopControlEnabled !== true) {
        throw new DesktopSecurityError(
            `IPC channel "${channel}" is disabled because desktopControlEnabled is false in brand configuration.`
        );
    }
}

function registerControlIpcHandlers(
    handlers: Map<DesktopIpcChannel, DesktopIpcInvokeHandler>,
    options: DesktopIpcRouterOptions
): void {
    handlers.set(DESKTOP_IPC_CHANNELS.ControlGetState, (payload) => {
        assertEmptyPayload(payload, DESKTOP_IPC_CHANNELS.ControlGetState);
        if (!options.ControlManager) {
            return {
                Platform: 'linux',
                OverlayState: 'off',
                AccessibilityGranted: false,
                KillSwitchAccelerator: 'CommandOrControl+Alt+Escape',
                ScreenShareActive: false,
                MdmDesktopControlPermitted: false,
                MdmPermissionCeiling: 'Disabled',
                MdmMaxLeaseDurationMs: null,
                PendingLease: null,
                ActiveLease: null,
                RemainingMs: 0,
                PendingAuditCount: 0,
            };
        }
        return SerializeDesktopControlState(options.ControlManager.GetStateSnapshot());
    });
    handlers.set(DESKTOP_IPC_CHANNELS.ControlRequestLease, async (payload) => {
        assertDesktopControlEnabled(options, DESKTOP_IPC_CHANNELS.ControlRequestLease);
        if (!options.ControlManager) {
            throw new DesktopSecurityError('DesktopControlHostManager is not configured on this desktop shell.');
        }
        const request = parseControlLeaseRequestPayload(payload);
        const lease = await options.ControlManager.RequestControlLease(request);
        return SerializeControlLease(lease);
    });
    handlers.set(DESKTOP_IPC_CHANNELS.ControlRespondConsent, async (payload, context) => {
        assertDesktopControlEnabled(options, DESKTOP_IPC_CHANNELS.ControlRespondConsent);
        if (!options.ControlManager) {
            throw new DesktopSecurityError('DesktopControlHostManager is not configured on this desktop shell.');
        }
        assertMainWindowOrConsentSender(options, context, DESKTOP_IPC_CHANNELS.ControlRespondConsent);
        const parsed = parseControlConsentResponsePayload(payload);
        const result = await options.ControlManager.RespondToConsentRequest(parsed.RequestId, parsed.Approved, {
            ExpectedLeaseId: parsed.LeaseId,
            ...(parsed.ApprovedLevel ? { ApprovedLevel: parsed.ApprovedLevel } : {}),
            ...(parsed.DurationMs !== undefined ? { DurationMs: parsed.DurationMs } : {}),
        });
        return result ? SerializeControlLease(result) : null;
    });
    handlers.set(DESKTOP_IPC_CHANNELS.ControlPause, async (payload) => {
        assertDesktopControlEnabled(options, DESKTOP_IPC_CHANNELS.ControlPause);
        if (!options.ControlManager) {
            throw new DesktopSecurityError('DesktopControlHostManager is not configured on this desktop shell.');
        }
        const reason = parseOptionalControlTransitionReason(payload, 'user-paused');
        const snap = await options.ControlManager.PauseControl(reason);
        return SerializeDesktopControlState(snap);
    });
    handlers.set(DESKTOP_IPC_CHANNELS.ControlResume, async (payload) => {
        assertEmptyPayload(payload, DESKTOP_IPC_CHANNELS.ControlResume);
        assertDesktopControlEnabled(options, DESKTOP_IPC_CHANNELS.ControlResume);
        if (!options.ControlManager) {
            throw new DesktopSecurityError('DesktopControlHostManager is not configured on this desktop shell.');
        }
        const snap = await options.ControlManager.ResumeControl();
        return SerializeDesktopControlState(snap);
    });
    handlers.set(DESKTOP_IPC_CHANNELS.ControlStop, async (payload) => {
        if (!options.ControlManager) {
            throw new DesktopSecurityError('DesktopControlHostManager is not configured on this desktop shell.');
        }
        const reason = parseOptionalControlTransitionReason(payload, 'user-stop');
        const snap = await options.ControlManager.EmergencyStop(reason);
        return SerializeDesktopControlState(snap);
    });
    handlers.set(DESKTOP_IPC_CHANNELS.ControlCheckAccessibility, async (payload) => {
        assertEmptyPayload(payload, DESKTOP_IPC_CHANNELS.ControlCheckAccessibility);
        if (options.DesktopControlEnabled !== true) {
            return false;
        }
        return options.ControlManager ? options.ControlManager.CheckAccessibilityPermission() : false;
    });
    handlers.set(DESKTOP_IPC_CHANNELS.ControlRequestAccessibility, async (payload) => {
        assertEmptyPayload(payload, DESKTOP_IPC_CHANNELS.ControlRequestAccessibility);
        assertDesktopControlEnabled(options, DESKTOP_IPC_CHANNELS.ControlRequestAccessibility);
        return options.ControlManager ? options.ControlManager.RequestAccessibilityPermission() : false;
    });
    handlers.set(DESKTOP_IPC_CHANNELS.ControlGetAuditLog, (payload) => {
        assertEmptyPayload(payload, DESKTOP_IPC_CHANNELS.ControlGetAuditLog);
        if (!options.ControlManager) {
            return [];
        }
        return options.ControlManager.GetAuditLog().map(SerializeControlAuditEntry);
    });
    handlers.set(DESKTOP_IPC_CHANNELS.ControlFlushAuditBuffer, async (payload) => {
        assertEmptyPayload(payload, DESKTOP_IPC_CHANNELS.ControlFlushAuditBuffer);
        if (!options.ControlManager) {
            return 0;
        }
        return options.ControlManager.FlushPendingAuditEntries();
    });
    handlers.set(DESKTOP_IPC_CHANNELS.ControlExecuteAction, async (payload, context) => {
        assertDesktopControlEnabled(options, DESKTOP_IPC_CHANNELS.ControlExecuteAction);
        if (!options.ControlManager) {
            throw new DesktopSecurityError('DesktopControlHostManager is not configured on this desktop shell.');
        }
        assertMainWindowSender(options, context, DESKTOP_IPC_CHANNELS.ControlExecuteAction);
        const actionRequest = parseControlActionRequestPayload(payload);
        const outcome = await options.ControlManager.ExecuteAction(actionRequest);
        return SerializeDesktopControlActionResult(outcome);
    });
    handlers.set(DESKTOP_IPC_CHANNELS.ControlSetScreenShareState, async (payload) => {
        if (!options.ControlManager) {
            throw new DesktopSecurityError('DesktopControlHostManager is not configured on this desktop shell.');
        }
        if (!IsPlainObject(payload) || typeof Reflect.get(payload, 'Active') !== 'boolean') {
            throw new DesktopSecurityError('Invalid IPC payload: ControlSetScreenShareState requires boolean "Active".');
        }
        const snap = await options.ControlManager.SetScreenShareActive(Boolean(Reflect.get(payload, 'Active')));
        return SerializeDesktopControlState(snap);
    });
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

function broadcastToShellWindows(
    shell: DesktopAppShell,
    channel: DesktopIpcChannel,
    payload: JsonValue,
    consentWindow: ElectronBrowserWindow | null = null,
    pinnedWidgetsManager?: PinnedDesktopWidgetsManager
): void {
    const targets = new Set<ElectronBrowserWindow>();
    if (shell.MainWindow && !shell.MainWindow.IsDestroyed()) {
        targets.add(shell.MainWindow);
    }
    if (consentWindow && !consentWindow.IsDestroyed()) {
        targets.add(consentWindow);
    }
    if (shell.QuickSummonWindow && !shell.QuickSummonWindow.IsDestroyed()) {
        targets.add(shell.QuickSummonWindow);
    }
    if (shell.TrayPopoverWindow && !shell.TrayPopoverWindow.IsDestroyed()) {
        targets.add(shell.TrayPopoverWindow);
    }
    if (shell.MiniBarWindow && !shell.MiniBarWindow.IsDestroyed()) {
        targets.add(shell.MiniBarWindow);
    }
    for (const win of shell.OpenDashboardWindows.values()) {
        if (!win.IsDestroyed()) {
            targets.add(win);
        }
    }
    for (const win of shell.OpenTearOffUrlWindows.values()) {
        if (!win.IsDestroyed()) {
            targets.add(win);
        }
    }
    for (const win of shell.SecondaryWindows) {
        if (!win.IsDestroyed()) {
            targets.add(win);
        }
    }
    if (pinnedWidgetsManager) {
        for (const entry of pinnedWidgetsManager.ListPinnedWidgets()) {
            if (!entry.Window.IsDestroyed()) {
                targets.add(entry.Window);
            }
        }
    }
    for (const win of targets) {
        win.Send(channel, payload);
    }
}

function shouldIncludeNotetakerAnchorsForInvoke(
    options: DesktopIpcRouterOptions,
    context?: ElectronIpcInvokeContext
): boolean {
    if (context !== undefined) {
        return context.SenderOrigin?.trim().toLowerCase() === BUNDLED_SHELL_ORIGIN;
    }
    return options.AppShell.ActiveWorkspaceOrigin === null && options.AppShell.MainWindowOrigin === null;
}

function isBundledShellUrl(rawUrl: string): boolean {
    try {
        return NormalizeShellOrigin(rawUrl) === BUNDLED_SHELL_ORIGIN;
    } catch {
        return false;
    }
}

function isTrustedLocalShellWindow(
    win: ElectronBrowserWindow,
    isLocalCompanionSurface: boolean,
    shell: DesktopAppShell
): boolean {
    const currentUrl = win.GetURL?.()?.trim();
    if (currentUrl) {
        return isBundledShellUrl(currentUrl);
    }
    if (isLocalCompanionSurface) {
        return true;
    }
    return shell.ActiveWorkspaceOrigin === null && shell.MainWindowOrigin === null;
}

function broadcastNotetakerStateToShellWindows(
    shell: DesktopAppShell,
    fullPayload: JsonObject,
    redactedPayload: JsonObject,
    consentWindow: ElectronBrowserWindow | null = null,
    pinnedWidgetsManager?: PinnedDesktopWidgetsManager
): void {
    const delivered = new Set<ElectronBrowserWindow>();
    const sendToWindow = (win: ElectronBrowserWindow | null, isLocalCompanionSurface: boolean): void => {
        if (!win || win.IsDestroyed() || delivered.has(win)) {
            return;
        }
        delivered.add(win);
        const payload = isTrustedLocalShellWindow(win, isLocalCompanionSurface, shell) ? fullPayload : redactedPayload;
        win.Send(DESKTOP_IPC_CHANNELS.NotetakerStateChanged, payload);
    };

    if (pinnedWidgetsManager) {
        for (const entry of pinnedWidgetsManager.ListPinnedWidgets()) {
            sendToWindow(entry.Window, true);
        }
    }
    sendToWindow(shell.QuickSummonWindow, true);
    sendToWindow(shell.TrayPopoverWindow, true);
    sendToWindow(shell.MiniBarWindow, true);
    sendToWindow(consentWindow, true);

    sendToWindow(shell.MainWindow, false);
    for (const win of shell.OpenDashboardWindows.values()) {
        sendToWindow(win, false);
    }
    for (const win of shell.OpenTearOffUrlWindows.values()) {
        sendToWindow(win, false);
    }
    for (const win of shell.SecondaryWindows) {
        sendToWindow(win, false);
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

function parseNotificationInput(payload: RuntimeValue, deepLinkScheme: string): DesktopNotificationInput {
    if (!IsPlainObject(payload)) {
        throw new DesktopSecurityError('Invalid IPC payload: NotifyShow requires an object.');
    }
    const title = expectNonEmptyString(Reflect.get(payload, 'Title'), 'Title');
    const body = Reflect.get(payload, 'Body');
    if (typeof body !== 'string') {
        throw new DesktopSecurityError('Invalid IPC payload: "Body" must be a string.');
    }
    const clickUrl = expectOptionalString(payload, 'ClickDeepLinkUrl', 'ClickDeepLinkUrl');
    if (clickUrl !== undefined && !ParseMjDeepLink(clickUrl, [deepLinkScheme])) {
        throw new DesktopSecurityError(
            `Invalid IPC payload: "ClickDeepLinkUrl" must be a valid ${deepLinkScheme}:// deep link.`
        );
    }
    const actionsRaw = Reflect.get(payload, 'Actions');
    const actions = actionsRaw === undefined ? undefined : parseNotificationActions(actionsRaw, deepLinkScheme);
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

function parseNotificationActions(
    raw: RuntimeValue,
    deepLinkScheme: string
): readonly DesktopNotificationActionItem[] {
    if (!Array.isArray(raw)) {
        throw new DesktopSecurityError('Invalid IPC payload: "Actions" must be an array.');
    }
    return raw.map((item, idx) => {
        if (!IsPlainObject(item)) {
            throw new DesktopSecurityError(`Invalid IPC payload: "Actions[${idx}]" must be an object.`);
        }
        const label = expectNonEmptyString(Reflect.get(item, 'Label'), `Actions[${idx}].Label`);
        const deepLinkUrl = expectOptionalString(item, 'DeepLinkUrl', `Actions[${idx}].DeepLinkUrl`);
        if (deepLinkUrl !== undefined && !ParseMjDeepLink(deepLinkUrl, [deepLinkScheme])) {
            throw new DesktopSecurityError(
                `Invalid IPC payload: "Actions[${idx}].DeepLinkUrl" must be a valid ${deepLinkScheme}:// link.`
            );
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
    const rawWebPath = expectOptionalString(source, 'WebPath', 'WebPath');
    const webPath = rawWebPath !== undefined ? ValidateTearOffRelativePath(rawWebPath) : undefined;
    return {
        Route: route,
        ChatConversationId: expectOptionalString(source, 'ChatConversationId', 'ChatConversationId'),
        MessageId: expectOptionalString(source, 'MessageId', 'MessageId'),
        DashboardId: expectOptionalString(source, 'DashboardId', 'DashboardId'),
        EntityName: expectOptionalString(source, 'EntityName', 'EntityName'),
        RecordKey: expectOptionalString(source, 'RecordKey', 'RecordKey'),
        ApprovalId: expectOptionalString(source, 'ApprovalId', 'ApprovalId'),
        AppSlug: expectOptionalString(source, 'AppSlug', 'AppSlug'),
        InboxThreadKey: expectOptionalString(source, 'InboxThreadKey', 'InboxThreadKey'),
        NotificationId: expectOptionalString(source, 'NotificationId', 'NotificationId'),
        ...(webPath !== undefined ? { WebPath: webPath } : {}),
        VoiceSessionActive: expectOptionalBoolean(source, 'VoiceSessionActive', 'VoiceSessionActive'),
    };
}

const VALID_TITLEBAR_OVERLAY_COLOR_REGEX =
    /^(?:#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|transparent)$/;
const MAX_TITLEBAR_OVERLAY_HEIGHT_PX = 160; // Ceiling preventing oversized native titlebar overlay obscuring viewport

function parseOptionalHandshakeInfo(payload: RuntimeValue): JsonObject | undefined {
    if (payload === undefined || payload === null) {
        return undefined;
    }
    if (!IsJsonObject(payload)) {
        throw new DesktopSecurityError('Invalid IPC payload: ShellHandshake requires a plain JSON object.');
    }
    return payload;
}

function parseTearOffUrlPayload(payload: RuntimeValue): { readonly RelativePath: string; readonly Title?: string } {
    if (typeof payload === 'string') {
        return { RelativePath: ValidateTearOffRelativePath(payload) };
    }
    if (!IsPlainObject(payload)) {
        throw new DesktopSecurityError(
            'Invalid IPC payload: ShellTearOffUrl requires a relative path string or options object.'
        );
    }
    const rawPath = expectNonEmptyString(Reflect.get(payload, 'RelativePath'), 'RelativePath');
    const title = expectOptionalString(payload, 'Title', 'Title')?.trim();
    return {
        RelativePath: ValidateTearOffRelativePath(rawPath),
        ...(title ? { Title: title } : {}),
    };
}

function parseTitleBarOverlayThemePayload(payload: RuntimeValue): DesktopTitleBarOverlayTheme {
    if (!IsPlainObject(payload)) {
        throw new DesktopSecurityError('Invalid IPC payload: ShellSetTitleBarOverlayTheme requires an object.');
    }
    const color = expectValidOverlayColor(Reflect.get(payload, 'Color'), 'Color');
    const symbolColor = expectValidOverlayColor(Reflect.get(payload, 'SymbolColor'), 'SymbolColor');
    const heightRaw = Reflect.get(payload, 'Height');
    let height: number | undefined;
    if (heightRaw !== undefined) {
        if (
            typeof heightRaw !== 'number' ||
            !Number.isFinite(heightRaw) ||
            heightRaw <= 0 ||
            heightRaw > MAX_TITLEBAR_OVERLAY_HEIGHT_PX
        ) {
            throw new DesktopSecurityError(
                `Invalid IPC payload: "Height" must be a finite number between 1 and ${MAX_TITLEBAR_OVERLAY_HEIGHT_PX}.`
            );
        }
        height = Math.round(heightRaw);
    }
    return {
        Color: color,
        SymbolColor: symbolColor,
        ...(height !== undefined ? { Height: height } : {}),
    };
}

function expectValidOverlayColor(value: RuntimeValue, label: string): string {
    const raw = expectNonEmptyString(value, label);
    if (!VALID_TITLEBAR_OVERLAY_COLOR_REGEX.test(raw)) {
        throw new DesktopSecurityError(
            `Invalid IPC payload: "${label}" must be a valid CSS hex color or "transparent".`
        );
    }
    return raw;
}

function parseOptionalWorkspaceIdPayload(payload: RuntimeValue, channel: DesktopIpcChannel): string | undefined {
    if (payload === undefined || payload === null) {
        return undefined;
    }
    if (typeof payload === 'string') {
        const trimmed = payload.trim();
        return trimmed.length > 0 ? trimmed : undefined;
    }
    if (!IsPlainObject(payload)) {
        throw new DesktopSecurityError(`Invalid IPC payload: "${channel}" requires an object or WorkspaceId string.`);
    }
    const id = expectOptionalString(payload, 'WorkspaceId', 'WorkspaceId')?.trim();
    return id && id.length > 0 ? id : undefined;
}

function parseRequiredWorkspaceIdPayload(payload: RuntimeValue): string {
    if (typeof payload === 'string') {
        return expectNonEmptyString(payload, 'WorkspaceId');
    }
    if (!IsPlainObject(payload)) {
        throw new DesktopSecurityError(
            'Invalid IPC payload: ShellRemoveWorkspace requires a WorkspaceId string or object.'
        );
    }
    return expectNonEmptyString(Reflect.get(payload, 'WorkspaceId'), 'WorkspaceId');
}

function parseConnectWorkspaceUrlPayload(payload: RuntimeValue): string {
    if (typeof payload === 'string') {
        return expectNonEmptyString(payload, 'Url');
    }
    if (!IsPlainObject(payload)) {
        throw new DesktopSecurityError('Invalid IPC payload: ShellConnectWorkspace requires a URL string or { Url } object.');
    }
    return expectNonEmptyString(Reflect.get(payload, 'Url'), 'Url');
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
    readonly SuppressedReason?: 'unsupported' | 'do-not-disturb' | 'screen-share' | 'paused';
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

function serializeCaptureSourceDescriptor(source: DesktopCaptureSourceDescriptor): JsonObject {
    const out: JsonObject = {
        Id: source.Id,
        Name: source.Name,
        Kind: source.Kind,
        ThumbnailDataUrl: source.ThumbnailDataUrl,
    };
    if (source.DisplayId !== undefined) {
        out.DisplayId = source.DisplayId;
    }
    if (source.AppIconDataUrl !== undefined) {
        out.AppIconDataUrl = source.AppIconDataUrl;
    }
    return out;
}

function parseMediaPermissionKind(value: RuntimeValue): DesktopMediaPermissionKind {
    if (value === 'microphone' || value === 'camera' || value === 'screen') {
        return value;
    }
    throw new DesktopSecurityError('Invalid IPC payload: MediaPermissionKind must be microphone, camera, or screen.');
}

function parseAskMediaPermissionKind(value: RuntimeValue): 'microphone' | 'camera' {
    if (value === 'microphone' || value === 'camera') {
        return value;
    }
    throw new DesktopSecurityError('Invalid IPC payload: AskForMediaAccess only supports microphone or camera.');
}

function parseSystemPreferencesPane(value: RuntimeValue): DesktopSystemPreferencesPane {
    if (
        value === 'screen' ||
        value === 'accessibility' ||
        value === 'microphone' ||
        value === 'camera' ||
        value === 'notifications'
    ) {
        return value;
    }
    throw new DesktopSecurityError(
        'Invalid IPC payload: SystemPreferencesPane must be screen, accessibility, microphone, camera, or notifications.'
    );
}

function parseSelectDisplaySourcePayload(
    payload: RuntimeValue
): { readonly RequestId: string; readonly SourceId: string; readonly IncludeAudio: boolean; readonly AllowControl: boolean } {
    if (!IsPlainObject(payload)) {
        throw new DesktopSecurityError('Invalid IPC payload: MediaSelectDisplaySource requires an object.');
    }
    return {
        RequestId: expectNonEmptyString(Reflect.get(payload, 'RequestId'), 'RequestId'),
        SourceId: expectNonEmptyString(Reflect.get(payload, 'SourceId'), 'SourceId'),
        IncludeAudio: expectOptionalBoolean(payload, 'IncludeAudio', 'IncludeAudio') ?? false,
        AllowControl: expectOptionalBoolean(payload, 'AllowControl', 'AllowControl') ?? false,
    };
}

function parseQuickSummonSubmitPayload(payload: RuntimeValue): QuickSummonSubmitPayload {
    if (!IsPlainObject(payload)) {
        throw new DesktopSecurityError('Invalid IPC payload: CompanionSubmitQuickSummon requires an object.');
    }
    const routeRaw = Reflect.get(payload, 'Route');
    const route = routeRaw === undefined ? undefined : parsePrimaryRoute(routeRaw);
    const rawWebPath = expectOptionalString(payload, 'WebPath', 'WebPath');
    const webPath = rawWebPath !== undefined ? ValidateTearOffRelativePath(rawWebPath) : undefined;
    return {
        PromptText: expectOptionalString(payload, 'PromptText', 'PromptText'),
        AgentId: expectOptionalString(payload, 'AgentId', 'AgentId'),
        AgentName: expectOptionalString(payload, 'AgentName', 'AgentName'),
        StartVoice: expectOptionalBoolean(payload, 'StartVoice', 'StartVoice'),
        ConversationId: expectOptionalString(payload, 'ConversationId', 'ConversationId'),
        MessageId: expectOptionalString(payload, 'MessageId', 'MessageId'),
        DashboardId: expectOptionalString(payload, 'DashboardId', 'DashboardId'),
        ApprovalId: expectOptionalString(payload, 'ApprovalId', 'ApprovalId'),
        EntityName: expectOptionalString(payload, 'EntityName', 'EntityName'),
        RecordKey: expectOptionalString(payload, 'RecordKey', 'RecordKey'),
        AppSlug: expectOptionalString(payload, 'AppSlug', 'AppSlug'),
        InboxThreadKey: expectOptionalString(payload, 'InboxThreadKey', 'InboxThreadKey'),
        NotificationId: expectOptionalString(payload, 'NotificationId', 'NotificationId'),
        ...(webPath !== undefined ? { WebPath: webPath } : {}),
        ...(route ? { Route: route } : {}),
    };
}

function parseStartVoiceCallPayload(
    payload: RuntimeValue
): { readonly AgentId?: string; readonly AgentName?: string } {
    if (payload === undefined || payload === null) {
        return {};
    }
    if (!IsPlainObject(payload)) {
        throw new DesktopSecurityError('Invalid IPC payload: CompanionStartVoiceCall requires an object.');
    }
    return {
        AgentId: expectOptionalString(payload, 'AgentId', 'AgentId'),
        AgentName: expectOptionalString(payload, 'AgentName', 'AgentName'),
    };
}

function parseMiniBarStatus(value: RuntimeValue): RealtimeMiniBarConnectionStatus | undefined {
    if (value === undefined) {
        return undefined;
    }
    if (value === 'connecting' || value === 'connected' || value === 'reconnecting' || value === 'disconnected') {
        return value;
    }
    throw new DesktopSecurityError(
        'Invalid IPC payload: MiniBar Status must be connecting, connected, reconnecting, or disconnected.'
    );
}

function parseMiniBarStatePatch(payload: RuntimeValue): Partial<RealtimeMiniBarState> {
    if (payload === undefined || payload === null) {
        return {};
    }
    if (!IsPlainObject(payload)) {
        throw new DesktopSecurityError('Invalid IPC payload: MiniBar state update requires an object.');
    }
    const audioLevel = Reflect.get(payload, 'AudioLevel');
    if (audioLevel !== undefined && (typeof audioLevel !== 'number' || !Number.isFinite(audioLevel))) {
        throw new DesktopSecurityError('Invalid IPC payload: "AudioLevel" must be a finite number.');
    }
    const startedAt = Reflect.get(payload, 'StartedAtEpochMs');
    if (startedAt !== undefined && (typeof startedAt !== 'number' || !Number.isFinite(startedAt) || startedAt < 0)) {
        throw new DesktopSecurityError('Invalid IPC payload: "StartedAtEpochMs" must be a non-negative finite number.');
    }
    const status = parseMiniBarStatus(Reflect.get(payload, 'Status'));
    return {
        ...(expectOptionalBoolean(payload, 'Active', 'Active') !== undefined
            ? { Active: expectOptionalBoolean(payload, 'Active', 'Active') }
            : {}),
        ...(status ? { Status: status } : {}),
        ...(expectOptionalString(payload, 'RoomName', 'RoomName') !== undefined
            ? { RoomName: expectOptionalString(payload, 'RoomName', 'RoomName') }
            : {}),
        ...(expectOptionalString(payload, 'AgentName', 'AgentName') !== undefined
            ? { AgentName: expectOptionalString(payload, 'AgentName', 'AgentName') }
            : {}),
        ...(expectOptionalBoolean(payload, 'MicrophoneEnabled', 'MicrophoneEnabled') !== undefined
            ? { MicrophoneEnabled: expectOptionalBoolean(payload, 'MicrophoneEnabled', 'MicrophoneEnabled') }
            : {}),
        ...(expectOptionalBoolean(payload, 'CameraEnabled', 'CameraEnabled') !== undefined
            ? { CameraEnabled: expectOptionalBoolean(payload, 'CameraEnabled', 'CameraEnabled') }
            : {}),
        ...(expectOptionalBoolean(payload, 'ScreenShareEnabled', 'ScreenShareEnabled') !== undefined
            ? { ScreenShareEnabled: expectOptionalBoolean(payload, 'ScreenShareEnabled', 'ScreenShareEnabled') }
            : {}),
        ...(expectOptionalString(payload, 'ActiveSpeakerName', 'ActiveSpeakerName') !== undefined
            ? { ActiveSpeakerName: expectOptionalString(payload, 'ActiveSpeakerName', 'ActiveSpeakerName') }
            : {}),
        ...(typeof audioLevel === 'number' ? { AudioLevel: audioLevel } : {}),
        ...(expectOptionalBoolean(payload, 'DesktopControlActive', 'DesktopControlActive') !== undefined
            ? { DesktopControlActive: expectOptionalBoolean(payload, 'DesktopControlActive', 'DesktopControlActive') }
            : {}),
        ...(expectOptionalBoolean(payload, 'DesktopControlAvailable', 'DesktopControlAvailable') !== undefined
            ? {
                  DesktopControlAvailable: expectOptionalBoolean(
                      payload,
                      'DesktopControlAvailable',
                      'DesktopControlAvailable'
                  ),
              }
            : {}),
        ...(typeof startedAt === 'number' ? { StartedAtEpochMs: startedAt } : {}),
    };
}

function parseMiniBarAction(payload: RuntimeValue): RealtimeMiniBarActionType {
    if (
        payload === 'toggle-mic' ||
        payload === 'toggle-camera' ||
        payload === 'toggle-screen-share' ||
        payload === 'toggle-desktop-control' ||
        payload === 'expand-main' ||
        payload === 'hang-up'
    ) {
        return payload;
    }
    throw new DesktopSecurityError(`Invalid IPC payload: unsupported MiniBar action "${String(payload)}".`);
}

function parseCompanionSummaryPatch(payload: RuntimeValue): Partial<DesktopCompanionSummaryState> {
    if (!IsPlainObject(payload)) {
        throw new DesktopSecurityError('Invalid IPC payload: CompanionUpdateSummary requires an object.');
    }
    const connRaw = Reflect.get(payload, 'ConnectionStatus');
    let connectionStatus: DesktopCompanionSummaryState['ConnectionStatus'] | undefined;
    if (connRaw !== undefined) {
        if (
            connRaw === 'disconnected' ||
            connRaw === 'discovering' ||
            connRaw === 'connecting' ||
            connRaw === 'connected' ||
            connRaw === 'offline'
        ) {
            connectionStatus = connRaw;
        } else {
            throw new DesktopSecurityError('Invalid IPC payload: invalid ConnectionStatus.');
        }
    }
    const themeRaw = Reflect.get(payload, 'Theme');
    let theme: 'light' | 'dark' | undefined;
    if (themeRaw !== undefined) {
        if (themeRaw === 'light' || themeRaw === 'dark') {
            theme = themeRaw;
        } else {
            throw new DesktopSecurityError('Invalid IPC payload: invalid Theme.');
        }
    }
    const unreadRaw = Reflect.get(payload, 'UnreadNotificationCount');
    const unread =
        unreadRaw === undefined ? undefined : parseNonNegativeInteger(unreadRaw, 'UnreadNotificationCount');
    const agentsRaw = Reflect.get(payload, 'AvailableAgents');
    const threadsRaw = Reflect.get(payload, 'RecentThreads');
    const notificationsRaw = Reflect.get(payload, 'RecentNotifications');
    const brandLogosRaw = Reflect.get(payload, 'BrandLogos');
    const inboxAvailableRaw = Reflect.get(payload, 'InboxAvailable');
    if (inboxAvailableRaw !== undefined && typeof inboxAvailableRaw !== 'boolean') {
        throw new DesktopSecurityError('Invalid IPC payload: "InboxAvailable" must be a boolean.');
    }
    return {
        ...(connectionStatus ? { ConnectionStatus: connectionStatus } : {}),
        ...(theme ? { Theme: theme } : {}),
        ...(expectOptionalString(payload, 'ServerUrl', 'ServerUrl') !== undefined
            ? { ServerUrl: expectOptionalString(payload, 'ServerUrl', 'ServerUrl') }
            : {}),
        ...(expectOptionalString(payload, 'BrandDisplayName', 'BrandDisplayName') !== undefined
            ? { BrandDisplayName: expectOptionalString(payload, 'BrandDisplayName', 'BrandDisplayName') }
            : {}),
        ...(brandLogosRaw !== undefined ? { BrandLogos: parseCompanionBrandLogos(brandLogosRaw) } : {}),
        ...(expectOptionalString(payload, 'UserName', 'UserName') !== undefined
            ? { UserName: expectOptionalString(payload, 'UserName', 'UserName') }
            : {}),
        ...(expectOptionalString(payload, 'SelectedAgentId', 'SelectedAgentId') !== undefined
            ? { SelectedAgentId: expectOptionalString(payload, 'SelectedAgentId', 'SelectedAgentId') }
            : {}),
        ...(expectOptionalString(payload, 'SelectedAgentName', 'SelectedAgentName') !== undefined
            ? { SelectedAgentName: expectOptionalString(payload, 'SelectedAgentName', 'SelectedAgentName') }
            : {}),
        ...(agentsRaw !== undefined ? { AvailableAgents: parseCompanionAgentList(agentsRaw) } : {}),
        ...(threadsRaw !== undefined ? { RecentThreads: parseCompanionRecentItems(threadsRaw, 'RecentThreads') } : {}),
        ...(notificationsRaw !== undefined
            ? { RecentNotifications: parseCompanionRecentItems(notificationsRaw, 'RecentNotifications') }
            : {}),
        ...(unread !== undefined ? { UnreadNotificationCount: unread } : {}),
        ...(typeof inboxAvailableRaw === 'boolean' ? { InboxAvailable: inboxAvailableRaw } : {}),
    };
}

function parseCompanionBrandLogos(raw: RuntimeValue): CompanionBrandLogos {
    if (!IsPlainObject(raw)) {
        throw new DesktopSecurityError('Invalid IPC payload: "BrandLogos" must be an object.');
    }
    const light = Reflect.get(raw, 'lightMarkURL');
    const dark = Reflect.get(raw, 'darkMarkURL');
    const wordmark = Reflect.get(raw, 'wordmarkURL');
    const mono = Reflect.get(raw, 'monochromeURL');
    return {
        ...(IsSafeDesktopLogoUrl(light) ? { lightMarkURL: light.trim() } : {}),
        ...(IsSafeDesktopLogoUrl(dark) ? { darkMarkURL: dark.trim() } : {}),
        ...(IsSafeDesktopLogoUrl(wordmark) ? { wordmarkURL: wordmark.trim() } : {}),
        ...(IsSafeDesktopLogoUrl(mono) ? { monochromeURL: mono.trim() } : {}),
    };
}

function parseCompanionAgentList(raw: RuntimeValue): Array<{ readonly Id: string; readonly Name: string }> {
    if (!Array.isArray(raw)) {
        throw new DesktopSecurityError('Invalid IPC payload: "AvailableAgents" must be an array.');
    }
    return raw.map((item, idx) => {
        if (!IsPlainObject(item)) {
            throw new DesktopSecurityError(`Invalid IPC payload: "AvailableAgents[${idx}]" must be an object.`);
        }
        return {
            Id: expectNonEmptyString(Reflect.get(item, 'Id'), `AvailableAgents[${idx}].Id`),
            Name: expectNonEmptyString(Reflect.get(item, 'Name'), `AvailableAgents[${idx}].Name`),
        };
    });
}

function parseCompanionRecentItems(raw: RuntimeValue, label: string): CompanionRecentItem[] {
    if (!Array.isArray(raw)) {
        throw new DesktopSecurityError(`Invalid IPC payload: "${label}" must be an array.`);
    }
    return raw.map((item, idx) => {
        if (!IsPlainObject(item)) {
            throw new DesktopSecurityError(`Invalid IPC payload: "${label}[${idx}]" must be an object.`);
        }
        const kind = Reflect.get(item, 'Kind');
        if (kind !== 'thread' && kind !== 'record' && kind !== 'notification' && kind !== 'approval') {
            throw new DesktopSecurityError(
                `Invalid IPC payload: "${label}[${idx}].Kind" must be thread, record, notification, or approval.`
            );
        }
        const rawPriority = Reflect.get(item, 'Priority');
        const priority: 'Low' | 'Normal' | 'High' | undefined =
            rawPriority === 'Low' || rawPriority === 'Normal' || rawPriority === 'High'
                ? rawPriority
                : undefined;
        const rawTargetWebPath = expectOptionalString(item, 'TargetWebPath', `${label}[${idx}].TargetWebPath`);
        const targetWebPath = rawTargetWebPath !== undefined ? ValidateTearOffRelativePath(rawTargetWebPath) : undefined;
        return {
            Id: expectNonEmptyString(Reflect.get(item, 'Id'), `${label}[${idx}].Id`),
            Kind: kind,
            Title: expectNonEmptyString(Reflect.get(item, 'Title'), `${label}[${idx}].Title`),
            Subtitle: expectOptionalString(item, 'Subtitle', `${label}[${idx}].Subtitle`),
            EntityName: expectOptionalString(item, 'EntityName', `${label}[${idx}].EntityName`),
            RecordKey: expectOptionalString(item, 'RecordKey', `${label}[${idx}].RecordKey`),
            ConversationId: expectOptionalString(item, 'ConversationId', `${label}[${idx}].ConversationId`),
            MessageId: expectOptionalString(item, 'MessageId', `${label}[${idx}].MessageId`),
            DashboardId: expectOptionalString(item, 'DashboardId', `${label}[${idx}].DashboardId`),
            ApprovalId: expectOptionalString(item, 'ApprovalId', `${label}[${idx}].ApprovalId`),
            AppSlug: expectOptionalString(item, 'AppSlug', `${label}[${idx}].AppSlug`),
            InboxThreadKey: expectOptionalString(item, 'InboxThreadKey', `${label}[${idx}].InboxThreadKey`),
            DeepLinkUrl: expectOptionalString(item, 'DeepLinkUrl', `${label}[${idx}].DeepLinkUrl`),
            NotificationId: expectOptionalString(item, 'NotificationId', `${label}[${idx}].NotificationId`),
            NeedsAction: expectOptionalBoolean(item, 'NeedsAction', `${label}[${idx}].NeedsAction`),
            ...(priority ? { Priority: priority } : {}),
            IsUnread: expectOptionalBoolean(item, 'IsUnread', `${label}[${idx}].IsUnread`),
            CreatedAt: expectOptionalString(item, 'CreatedAt', `${label}[${idx}].CreatedAt`),
            InboxPath: expectOptionalString(item, 'InboxPath', `${label}[${idx}].InboxPath`),
            ...(targetWebPath !== undefined ? { TargetWebPath: targetWebPath } : {}),
            IconClass: expectOptionalString(item, 'IconClass', `${label}[${idx}].IconClass`),
            AccentColor: expectOptionalString(item, 'AccentColor', `${label}[${idx}].AccentColor`),
            CategoryLabel: expectOptionalString(item, 'CategoryLabel', `${label}[${idx}].CategoryLabel`),
            SourceLabel: expectOptionalString(item, 'SourceLabel', `${label}[${idx}].SourceLabel`),
            ChannelLabel: expectOptionalString(item, 'ChannelLabel', `${label}[${idx}].ChannelLabel`),
            ResourceTypeId: expectOptionalString(item, 'ResourceTypeId', `${label}[${idx}].ResourceTypeId`),
            ResourceTypeName: expectOptionalString(item, 'ResourceTypeName', `${label}[${idx}].ResourceTypeName`),
            ResourceRecordId: expectOptionalString(item, 'ResourceRecordId', `${label}[${idx}].ResourceRecordId`),
            ResourceConfiguration: expectOptionalString(
                item,
                'ResourceConfiguration',
                `${label}[${idx}].ResourceConfiguration`
            ),
        };
    });
}

/** Ensures every JSON array field helper remains strongly typed if needed by callers. */
export function EnsureJsonArray(values: readonly JsonValue[]): JsonArray {
    return [...values];
}

function parseControlLeaseRequestPayload(payload: RuntimeValue): ControlLeaseRequest {
    if (!IsPlainObject(payload)) {
        throw new DesktopSecurityError('Invalid IPC payload: ControlRequestLease requires an object.');
    }
    const requestId = expectNonEmptyString(Reflect.get(payload, 'RequestId'), 'RequestId');
    const sessionId = expectNonEmptyString(Reflect.get(payload, 'SessionId'), 'SessionId');
    const requesterName = expectNonEmptyString(Reflect.get(payload, 'RequesterName'), 'RequesterName');
    const requesterId = expectOptionalString(payload, 'RequesterId', 'RequesterId');
    const kindRaw = Reflect.get(payload, 'RequesterKind');
    const requesterKind: 'agent' | 'operator' = kindRaw === 'operator' ? 'operator' : 'agent';
    const levelRaw = Reflect.get(payload, 'RequestedLevel');
    if (!SupportPermissionLadder.IsValidLevel(levelRaw)) {
        throw new DesktopSecurityError('Invalid IPC payload: "RequestedLevel" must be a valid SupportPermissionLevel.');
    }
    const durationRaw = Reflect.get(payload, 'RequestedDurationMs');
    const requestedDurationMs =
        typeof durationRaw === 'number' && Number.isFinite(durationRaw) && durationRaw > 0 ? durationRaw : undefined;
    const reason = expectOptionalString(payload, 'Reason', 'Reason');
    return {
        RequestId: requestId,
        SessionId: sessionId,
        RequesterName: requesterName,
        ...(requesterId ? { RequesterId: requesterId } : {}),
        RequesterKind: requesterKind,
        RequestedLevel: levelRaw,
        ...(requestedDurationMs !== undefined ? { RequestedDurationMs: requestedDurationMs } : {}),
        ...(reason ? { Reason: reason } : {}),
    };
}

function assertBundledShellSender(
    context: ElectronIpcInvokeContext | undefined,
    channel: string
): void {
    const normalizedOrigin = context?.SenderOrigin?.trim().toLowerCase();
    if (normalizedOrigin !== BUNDLED_SHELL_ORIGIN) {
        throw new DesktopSecurityError(
            `IPC channel "${channel}" is restricted to trusted "${BUNDLED_SHELL_ORIGIN}" shell windows.`
        );
    }
}

function assertConnectWorkspaceSender(
    context: ElectronIpcInvokeContext | undefined,
    channel: string
): void {
    assertBundledShellSender(context, channel);
}

function assertDisplayPickerSender(
    options: DesktopIpcRouterOptions,
    context: ElectronIpcInvokeContext | undefined,
    channel: string
): void {
    const normalizedOrigin = context?.SenderOrigin?.trim().toLowerCase();
    if (normalizedOrigin !== BUNDLED_SHELL_ORIGIN) {
        throw new DesktopSecurityError(
            `IPC channel "${channel}" is restricted to trusted "${BUNDLED_SHELL_ORIGIN}" picker windows.`
        );
    }
    if (options.AppShell.ActiveWorkspaceOrigin) {
        const pickerWindowId = options.GetStandaloneScreenPickerWindowId?.() ?? null;
        if (
            pickerWindowId === null ||
            context?.SenderWindowId === undefined ||
            context.SenderWindowId !== pickerWindowId
        ) {
            throw new DesktopSecurityError(
                `IPC channel "${channel}" is restricted to the standalone screen-picker window while connected to a remote workspace.`
            );
        }
    }
}

function assertMainWindowOrConsentSender(
    options: DesktopIpcRouterOptions,
    context: ElectronIpcInvokeContext | undefined,
    channel: string
): void {
    const normalizedOrigin = context?.SenderOrigin?.trim().toLowerCase();
    if (normalizedOrigin !== BUNDLED_SHELL_ORIGIN) {
        throw new DesktopSecurityError(
            `IPC channel "${channel}" requires trusted "${BUNDLED_SHELL_ORIGIN}" sender origin and is restricted to the main desktop shell or active consent window.`
        );
    }
    const consentWindowId = options.GetConsentWindow?.()?.Id;
    if (options.AppShell.ActiveWorkspaceOrigin) {
        if (
            consentWindowId === undefined ||
            context?.SenderWindowId === undefined ||
            context.SenderWindowId !== consentWindowId
        ) {
            throw new DesktopSecurityError(
                `IPC channel "${channel}" is restricted to the active consent window while connected to a remote workspace.`
            );
        }
        return;
    }
    const mainWindowId = options.AppShell.MainWindow?.Id;
    if (
        context?.SenderWindowId !== undefined &&
        ((mainWindowId !== undefined && context.SenderWindowId === mainWindowId) ||
            (consentWindowId !== undefined && context.SenderWindowId === consentWindowId))
    ) {
        return;
    }
    throw new DesktopSecurityError(
        `IPC channel "${channel}" is restricted to the main desktop shell or active consent window.`
    );
}

function assertMainWindowSender(
    options: DesktopIpcRouterOptions,
    context: ElectronIpcInvokeContext | undefined,
    channel: string
): void {
    const mainWindowId = options.AppShell.MainWindow?.Id;
    if (context !== undefined) {
        if (
            context.SenderWindowId === undefined ||
            mainWindowId === undefined ||
            context.SenderWindowId !== mainWindowId
        ) {
            throw new DesktopSecurityError(
                `IPC channel "${channel}" is restricted to the main desktop shell window.`
            );
        }
    } else if (mainWindowId !== undefined) {
        throw new DesktopSecurityError(
            `IPC channel "${channel}" requires verified main-window sender context.`
        );
    }
}

function parseControlConsentResponsePayload(payload: RuntimeValue): {
    readonly RequestId: string;
    readonly LeaseId: string;
    readonly Approved: boolean;
    readonly ApprovedLevel?: SupportPermissionLevel;
    readonly DurationMs?: number;
} {
    if (!IsPlainObject(payload)) {
        throw new DesktopSecurityError('Invalid IPC payload: ControlRespondConsent requires an object.');
    }
    const requestId = expectNonEmptyString(Reflect.get(payload, 'RequestId'), 'RequestId');
    const leaseId = expectNonEmptyString(Reflect.get(payload, 'LeaseId'), 'LeaseId');
    const approvedRaw = Reflect.get(payload, 'Approved');
    if (typeof approvedRaw !== 'boolean') {
        throw new DesktopSecurityError('Invalid IPC payload: "Approved" must be a boolean.');
    }
    const levelRaw = Reflect.get(payload, 'ApprovedLevel');
    let approvedLevel: SupportPermissionLevel | undefined;
    if (levelRaw !== undefined && levelRaw !== null) {
        if (!SupportPermissionLadder.IsValidLevel(levelRaw)) {
            throw new DesktopSecurityError('Invalid IPC payload: "ApprovedLevel" must be a valid SupportPermissionLevel.');
        }
        approvedLevel = levelRaw;
    }
    const durationRaw = Reflect.get(payload, 'DurationMs');
    const durationMs =
        typeof durationRaw === 'number' && Number.isFinite(durationRaw) && durationRaw > 0 ? durationRaw : undefined;
    return {
        RequestId: requestId,
        LeaseId: leaseId,
        Approved: approvedRaw,
        ...(approvedLevel ? { ApprovedLevel: approvedLevel } : {}),
        ...(durationMs !== undefined ? { DurationMs: durationMs } : {}),
    };
}

function parseControlActionRequestPayload(payload: RuntimeValue): DesktopControlActionRequest {
    if (!IsPlainObject(payload)) {
        throw new DesktopSecurityError('Invalid IPC payload: ControlExecuteAction requires an object.');
    }
    const kind = Reflect.get(payload, 'Kind');
    // G8: caller-supplied ApprovedByUser over IPC carries zero authority and is ignored.
    const approvedByUser: boolean | undefined = undefined;
    const spaceRaw = Reflect.get(payload, 'CoordinateSpace');
    const coordinateSpace: 'global' | 'shared-display' | undefined =
        spaceRaw === 'shared-display' || spaceRaw === 'global' ? spaceRaw : undefined;
    switch (kind) {
        case 'snapshot':
            return { Kind: 'snapshot', ...(approvedByUser !== undefined ? { ApprovedByUser: approvedByUser } : {}) };
        case 'getActiveWindowInfo':
            return {
                Kind: 'getActiveWindowInfo',
                ...(approvedByUser !== undefined ? { ApprovedByUser: approvedByUser } : {}),
            };
        case 'getAccessibilityTree': {
            const maxDepthRaw = Reflect.get(payload, 'MaxDepth');
            const maxDepth =
                typeof maxDepthRaw === 'number' && Number.isFinite(maxDepthRaw) && maxDepthRaw > 0
                    ? Math.floor(maxDepthRaw)
                    : undefined;
            return {
                Kind: 'getAccessibilityTree',
                ...(maxDepth !== undefined ? { MaxDepth: maxDepth } : {}),
                ...(approvedByUser !== undefined ? { ApprovedByUser: approvedByUser } : {}),
            };
        }
        case 'moveMouse':
            return {
                Kind: 'moveMouse',
                X: parseFiniteNumber(Reflect.get(payload, 'X'), 'X'),
                Y: parseFiniteNumber(Reflect.get(payload, 'Y'), 'Y'),
                ...(coordinateSpace ? { CoordinateSpace: coordinateSpace } : {}),
                ...(approvedByUser !== undefined ? { ApprovedByUser: approvedByUser } : {}),
            };
        case 'click':
        case 'doubleClick': {
            const button = parseOptionalMouseButton(Reflect.get(payload, 'Button'));
            return {
                Kind: kind,
                X: parseFiniteNumber(Reflect.get(payload, 'X'), 'X'),
                Y: parseFiniteNumber(Reflect.get(payload, 'Y'), 'Y'),
                ...(button ? { Button: button } : {}),
                ...(coordinateSpace ? { CoordinateSpace: coordinateSpace } : {}),
                ...(approvedByUser !== undefined ? { ApprovedByUser: approvedByUser } : {}),
            };
        }
        case 'drag': {
            const button = parseOptionalMouseButton(Reflect.get(payload, 'Button'));
            return {
                Kind: 'drag',
                FromX: parseFiniteNumber(Reflect.get(payload, 'FromX'), 'FromX'),
                FromY: parseFiniteNumber(Reflect.get(payload, 'FromY'), 'FromY'),
                ToX: parseFiniteNumber(Reflect.get(payload, 'ToX'), 'ToX'),
                ToY: parseFiniteNumber(Reflect.get(payload, 'ToY'), 'ToY'),
                ...(button ? { Button: button } : {}),
                ...(coordinateSpace ? { CoordinateSpace: coordinateSpace } : {}),
                ...(approvedByUser !== undefined ? { ApprovedByUser: approvedByUser } : {}),
            };
        }
        case 'scroll': {
            const xRaw = Reflect.get(payload, 'X');
            const yRaw = Reflect.get(payload, 'Y');
            return {
                Kind: 'scroll',
                DeltaX: parseFiniteNumber(Reflect.get(payload, 'DeltaX'), 'DeltaX'),
                DeltaY: parseFiniteNumber(Reflect.get(payload, 'DeltaY'), 'DeltaY'),
                ...(typeof xRaw === 'number' && Number.isFinite(xRaw) ? { X: xRaw } : {}),
                ...(typeof yRaw === 'number' && Number.isFinite(yRaw) ? { Y: yRaw } : {}),
                ...(coordinateSpace ? { CoordinateSpace: coordinateSpace } : {}),
                ...(approvedByUser !== undefined ? { ApprovedByUser: approvedByUser } : {}),
            };
        }
        case 'typeText': {
            const textRaw = Reflect.get(payload, 'Text');
            if (typeof textRaw !== 'string') {
                throw new DesktopSecurityError('Invalid IPC payload: "Text" must be a string.');
            }
            return {
                Kind: 'typeText',
                Text: textRaw,
                ...(approvedByUser !== undefined ? { ApprovedByUser: approvedByUser } : {}),
            };
        }
        case 'keyPress': {
            const key = expectNonEmptyString(Reflect.get(payload, 'Key'), 'Key');
            const modsRaw = Reflect.get(payload, 'Modifiers');
            const modifiers = Array.isArray(modsRaw)
                ? modsRaw.filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
                : undefined;
            return {
                Kind: 'keyPress',
                Key: key,
                ...(modifiers && modifiers.length > 0 ? { Modifiers: modifiers } : {}),
                ...(approvedByUser !== undefined ? { ApprovedByUser: approvedByUser } : {}),
            };
        }
        case 'moveActiveWindowToDisplay':
            return {
                Kind: 'moveActiveWindowToDisplay',
                ...(approvedByUser !== undefined ? { ApprovedByUser: approvedByUser } : {}),
            };
        case 'setElementValue': {
            const role = expectNonEmptyString(Reflect.get(payload, 'Role'), 'Role');
            const value = parseFiniteNumber(Reflect.get(payload, 'Value'), 'Value');
            const nameRaw = Reflect.get(payload, 'Name');
            const name = typeof nameRaw === 'string' && nameRaw.trim().length > 0 ? nameRaw.trim() : undefined;
            const normalized = Reflect.get(payload, 'Normalized') === true;
            const rawBounds = Reflect.get(payload, 'Bounds');
            let bounds: { X: number; Y: number; Width: number; Height: number } | undefined;
            if (IsPlainObject(rawBounds)) {
                const bx = parseFiniteNumber(Reflect.get(rawBounds, 'X'), 'Bounds.X');
                const by = parseFiniteNumber(Reflect.get(rawBounds, 'Y'), 'Bounds.Y');
                const bw = parseFiniteNumber(Reflect.get(rawBounds, 'Width'), 'Bounds.Width');
                const bh = parseFiniteNumber(Reflect.get(rawBounds, 'Height'), 'Bounds.Height');
                if (bw > 0 && bh > 0) {
                    bounds = { X: bx, Y: by, Width: bw, Height: bh };
                }
            }
            return {
                Kind: 'setElementValue',
                Role: role,
                Value: value,
                ...(name ? { Name: name } : {}),
                ...(bounds ? { Bounds: bounds } : {}),
                ...(normalized ? { Normalized: true } : {}),
                ...(coordinateSpace ? { CoordinateSpace: coordinateSpace } : {}),
                ...(approvedByUser !== undefined ? { ApprovedByUser: approvedByUser } : {}),
            };
        }
        default:
            throw new DesktopSecurityError(`Invalid IPC payload: unsupported desktop control action kind.`);
    }
}

function parseFiniteNumber(value: RuntimeValue, label: string): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new DesktopSecurityError(`Invalid IPC payload: "${label}" must be a finite number.`);
    }
    return value;
}

function parseOptionalMouseButton(value: RuntimeValue): DesktopMouseButton | undefined {
    if (value === undefined || value === null) {
        return undefined;
    }
    if (value === 'left' || value === 'right' || value === 'middle') {
        return value;
    }
    throw new DesktopSecurityError('Invalid IPC payload: "Button" must be left, right, or middle.');
}

function parseOptionalControlTransitionReason(
    payload: RuntimeValue,
    fallback: ControlLeaseTransitionReason
): ControlLeaseTransitionReason {
    if (payload === undefined || payload === null) {
        return fallback;
    }
    const raw = IsPlainObject(payload) ? Reflect.get(payload, 'Reason') : payload;
    if (
        raw === 'user-paused' ||
        raw === 'user-stop' ||
        raw === 'kill-switch' ||
        raw === 'mouse-takeover' ||
        raw === 'session-ended' ||
        raw === 'permission-revoked'
    ) {
        return raw;
    }
    return fallback;
}
