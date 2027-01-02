/**
 * @fileoverview Floating Realtime Mini-Bar window controller and companion summary state
 * coordinator for `@memberjunction/desktop-app`.
 *
 * Manages the always-on-top compact pill/bar visible while an agent voice/video/screen-share
 * session is active (`app://mj-shell/mini-bar.html`) and shared companion state mirrored into
 * Quick Summon (`app://mj-shell/quick-summon.html`) and Tray Popover (`app://mj-shell/tray.html`).
 */

import type { JsonObject } from '@memberjunction/interactive-component-types';
import type {
    DisplayBounds,
    ElectronBrowserWindow,
    ElectronBrowserWindowFactory,
    ElectronScreenHost,
} from '../contracts/electron-host.js';
import { BuildPreloadWebPreferences } from '../preload/desktop-preload-bridge.js';

/** Default `app://` URL for the bundled Floating Realtime Mini-Bar overlay. */
export const DEFAULT_MINI_BAR_URL = 'app://mj-shell/mini-bar.html';

const DEFAULT_MINI_BAR_WIDTH = 560; // Compact floating pill width accommodating waveform + 6 controls
const DEFAULT_MINI_BAR_HEIGHT = 76; // Compact floating pill height with shadow margin
const DEFAULT_MINI_BAR_BOTTOM_OFFSET = 28; // Vertical clearance above dock/taskbar in DIP

/** Realtime session connection status reflected in the Floating Realtime Mini-Bar. */
export type RealtimeMiniBarConnectionStatus = 'connecting' | 'connected' | 'reconnecting' | 'disconnected';

/** Interactive actions triggered from the Floating Realtime Mini-Bar controls. */
export type RealtimeMiniBarActionType =
    | 'toggle-mic'
    | 'toggle-camera'
    | 'toggle-screen-share'
    | 'toggle-desktop-control'
    | 'expand-main'
    | 'hang-up';

/** Strongly typed state snapshot rendered by the Floating Realtime Mini-Bar. */
export interface RealtimeMiniBarState {
    readonly Active: boolean;
    readonly Status: RealtimeMiniBarConnectionStatus;
    readonly RoomName?: string;
    readonly AgentName?: string;
    readonly MicrophoneEnabled: boolean;
    readonly CameraEnabled: boolean;
    readonly ScreenShareEnabled: boolean;
    readonly ActiveSpeakerName?: string;
    readonly AudioLevel: number;
    readonly DesktopControlActive: boolean;
    readonly DesktopControlAvailable: boolean;
    readonly StartedAtEpochMs?: number;
}

/** Recent notification or approval item mirrored into the Tray Popover and Quick Summon. */
export interface CompanionRecentItem {
    readonly Id: string;
    readonly Kind: 'thread' | 'record' | 'notification' | 'approval';
    readonly Title: string;
    readonly Subtitle?: string;
    readonly EntityName?: string;
    readonly RecordKey?: string;
    readonly ConversationId?: string;
    readonly MessageId?: string;
    readonly DashboardId?: string;
    readonly ApprovalId?: string;
    readonly AppSlug?: string;
    readonly InboxThreadKey?: string;
    readonly DeepLinkUrl?: string;
    readonly NotificationId?: string;
    readonly NeedsAction?: boolean;
    readonly Priority?: 'Low' | 'Normal' | 'High';
    readonly IsUnread?: boolean;
    readonly CreatedAt?: string;
    readonly InboxPath?: string;
    readonly TargetWebPath?: string;
    readonly IconClass?: string;
    readonly AccentColor?: string;
    readonly CategoryLabel?: string;
    readonly SourceLabel?: string;
    readonly ChannelLabel?: string;
    readonly ResourceTypeId?: string;
    readonly ResourceTypeName?: string;
    readonly ResourceRecordId?: string;
    readonly ResourceConfiguration?: string;
}

/** Brand logos mirrored from the main desktop shell into companion surfaces (Tray Popover). */
export interface CompanionBrandLogos {
    // case-violation-ok-legacy-back-compat: canonical ThemeLogos shape from @memberjunction/theme-engine
    readonly lightMarkURL?: string;
    // case-violation-ok-legacy-back-compat: canonical ThemeLogos shape from @memberjunction/theme-engine
    readonly darkMarkURL?: string;
    // case-violation-ok-legacy-back-compat: canonical ThemeLogos shape from @memberjunction/theme-engine
    readonly wordmarkURL?: string;
    // case-violation-ok-legacy-back-compat: canonical ThemeLogos shape from @memberjunction/theme-engine
    readonly monochromeURL?: string;
}

/** Shared companion summary mirrored from the main desktop renderer into Quick Summon & Tray. */
export interface DesktopCompanionSummaryState {
    readonly ConnectionStatus: 'disconnected' | 'discovering' | 'connecting' | 'connected' | 'offline';
    readonly Theme?: 'light' | 'dark';
    readonly ServerUrl?: string;
    readonly BrandDisplayName?: string;
    readonly BrandLogos?: CompanionBrandLogos;
    readonly UserName?: string;
    readonly SelectedAgentId?: string;
    readonly SelectedAgentName?: string;
    readonly AvailableAgents: readonly { readonly Id: string; readonly Name: string }[];
    readonly RecentThreads: readonly CompanionRecentItem[];
    readonly RecentNotifications: readonly CompanionRecentItem[];
    readonly UnreadNotificationCount: number;
    /**
     * Whether the connected workspace exposes the Unified Inbox application (`/app/inbox`).
     * `undefined` indicates capabilities have not been reported yet (e.g., disconnected).
     */
    readonly InboxAvailable?: boolean;
}

/** Configuration options for {@link DesktopRealtimeMiniBarController}. */
export interface DesktopRealtimeMiniBarControllerOptions {
    readonly WindowFactory: ElectronBrowserWindowFactory;
    readonly ScreenHost: ElectronScreenHost;
    readonly PreloadScriptPath?: string;
    readonly MiniBarUrl?: string;
    /** Active brand display name used to title the floating mini-bar window and seed companion summary. */
    readonly AppName?: string;
    /** Whether opt-in desktop control is enabled for this brand build (Decision D1 default: `false`). */
    readonly DesktopControlEnabled?: boolean;
    readonly OnStateChanged?: (state: RealtimeMiniBarState) => void;
    readonly OnAction?: (action: RealtimeMiniBarActionType) => Promise<void> | void;
    readonly OnExpandMainWindow?: () => Promise<void> | void;
}

/** Default inactive state for the Floating Realtime Mini-Bar. */
export function CreateInitialRealtimeMiniBarState(): RealtimeMiniBarState {
    return {
        Active: false,
        Status: 'disconnected',
        MicrophoneEnabled: true,
        CameraEnabled: false,
        ScreenShareEnabled: false,
        AudioLevel: 0,
        DesktopControlActive: false,
        DesktopControlAvailable: false,
    };
}

/** Default initial companion summary before the main renderer hydrates workspace data. */
export function CreateInitialCompanionSummaryState(): DesktopCompanionSummaryState {
    return {
        ConnectionStatus: 'disconnected',
        AvailableAgents: [],
        RecentThreads: [],
        RecentNotifications: [],
        UnreadNotificationCount: 0,
    };
}

/** Serializes a {@link RealtimeMiniBarState} into a plain {@link JsonObject} for IPC delivery. */
export function SerializeRealtimeMiniBarState(state: RealtimeMiniBarState): JsonObject {
    const obj: JsonObject = {
        Active: state.Active,
        Status: state.Status,
        MicrophoneEnabled: state.MicrophoneEnabled,
        CameraEnabled: state.CameraEnabled,
        ScreenShareEnabled: state.ScreenShareEnabled,
        AudioLevel: clampAudioLevel(state.AudioLevel),
        DesktopControlActive: state.DesktopControlActive,
        DesktopControlAvailable: state.DesktopControlAvailable,
    };
    if (state.RoomName !== undefined) {
        obj.RoomName = state.RoomName;
    }
    if (state.AgentName !== undefined) {
        obj.AgentName = state.AgentName;
    }
    if (state.ActiveSpeakerName !== undefined) {
        obj.ActiveSpeakerName = state.ActiveSpeakerName;
    }
    if (state.StartedAtEpochMs !== undefined) {
        obj.StartedAtEpochMs = state.StartedAtEpochMs;
    }
    return obj;
}

/** Serializes a {@link DesktopCompanionSummaryState} into a plain {@link JsonObject} for IPC delivery. */
export function SerializeCompanionSummaryState(summary: DesktopCompanionSummaryState): JsonObject {
    const obj: JsonObject = {
        ConnectionStatus: summary.ConnectionStatus,
        AvailableAgents: summary.AvailableAgents.map((a) => ({ Id: a.Id, Name: a.Name })),
        RecentThreads: summary.RecentThreads.map(serializeCompanionRecentItem),
        RecentNotifications: summary.RecentNotifications.map(serializeCompanionRecentItem),
        UnreadNotificationCount: summary.UnreadNotificationCount,
    };
    if (summary.Theme !== undefined) {
        obj.Theme = summary.Theme;
    }
    if (summary.ServerUrl !== undefined) {
        obj.ServerUrl = summary.ServerUrl;
    }
    if (summary.BrandDisplayName !== undefined) {
        obj.BrandDisplayName = summary.BrandDisplayName;
    }
    if (summary.BrandLogos !== undefined) {
        const logosObj: JsonObject = {};
        if (summary.BrandLogos.lightMarkURL !== undefined) {
            logosObj.lightMarkURL = summary.BrandLogos.lightMarkURL;
        }
        if (summary.BrandLogos.darkMarkURL !== undefined) {
            logosObj.darkMarkURL = summary.BrandLogos.darkMarkURL;
        }
        if (summary.BrandLogos.wordmarkURL !== undefined) {
            logosObj.wordmarkURL = summary.BrandLogos.wordmarkURL;
        }
        if (summary.BrandLogos.monochromeURL !== undefined) {
            logosObj.monochromeURL = summary.BrandLogos.monochromeURL;
        }
        obj.BrandLogos = logosObj;
    }
    if (summary.UserName !== undefined) {
        obj.UserName = summary.UserName;
    }
    if (summary.SelectedAgentId !== undefined) {
        obj.SelectedAgentId = summary.SelectedAgentId;
    }
    if (summary.SelectedAgentName !== undefined) {
        obj.SelectedAgentName = summary.SelectedAgentName;
    }
    if (summary.InboxAvailable !== undefined) {
        obj.InboxAvailable = summary.InboxAvailable;
    }
    return obj;
}

/**
 * Manages the always-on-top compact Floating Realtime Mini-Bar window (`app://mj-shell/mini-bar.html`)
 * that appears while an agent voice, video, or screen-share session is active.
 */
export class DesktopRealtimeMiniBarController {
    private readonly windowFactory: ElectronBrowserWindowFactory;
    private readonly screenHost: ElectronScreenHost;
    private readonly preloadScriptPath?: string;
    private readonly miniBarUrl: string;
    private readonly appName: string;
    private readonly desktopControlEnabled: boolean;
    private readonly onStateChanged?: (state: RealtimeMiniBarState) => void;
    private readonly onAction?: (action: RealtimeMiniBarActionType) => Promise<void> | void;
    private readonly onExpandMainWindow?: () => Promise<void> | void;

    private miniBarWindow: ElectronBrowserWindow | null = null;
    private state: RealtimeMiniBarState = CreateInitialRealtimeMiniBarState();
    private summary: DesktopCompanionSummaryState = CreateInitialCompanionSummaryState();

    constructor(options: DesktopRealtimeMiniBarControllerOptions) {
        this.windowFactory = options.WindowFactory;
        this.screenHost = options.ScreenHost;
        this.preloadScriptPath = options.PreloadScriptPath;
        this.miniBarUrl = options.MiniBarUrl ?? DEFAULT_MINI_BAR_URL;
        this.appName = options.AppName?.trim() || 'MemberJunction';
        this.desktopControlEnabled = options.DesktopControlEnabled === true;
        this.onStateChanged = options.OnStateChanged;
        this.onAction = options.OnAction;
        this.onExpandMainWindow = options.OnExpandMainWindow;
        this.state = {
            ...this.state,
            DesktopControlAvailable: this.desktopControlEnabled,
            DesktopControlActive: false,
        };
        if (options.AppName?.trim()) {
            this.summary = {
                ...this.summary,
                BrandDisplayName: this.appName,
            };
        }
    }

    /** Returns the current live Floating Realtime Mini-Bar state. */
    public get CurrentState(): RealtimeMiniBarState {
        return { ...this.state };
    }

    /** Returns the latest shared companion summary mirrored by the main desktop window. */
    public get CompanionSummary(): DesktopCompanionSummaryState {
        return {
            ...this.summary,
            AvailableAgents: [...this.summary.AvailableAgents],
            RecentThreads: [...this.summary.RecentThreads],
            RecentNotifications: [...this.summary.RecentNotifications],
        };
    }

    /** Returns the live Floating Realtime Mini-Bar window handle, if created and not destroyed. */
    public get MiniBarWindow(): ElectronBrowserWindow | null {
        return this.miniBarWindow && !this.miniBarWindow.IsDestroyed() ? this.miniBarWindow : null;
    }

    /** Returns `true` when the Floating Realtime Mini-Bar window is currently visible. */
    public get IsVisible(): boolean {
        return Boolean(this.MiniBarWindow?.IsVisible());
    }

    /** Updates shared companion summary (connection status, agents, recent threads/notifications). */
    public UpdateCompanionSummary(partial: Partial<DesktopCompanionSummaryState>): DesktopCompanionSummaryState {
        const merged: DesktopCompanionSummaryState = {
            ...this.summary,
            ...partial,
            ...(partial.AvailableAgents ? { AvailableAgents: [...partial.AvailableAgents] } : {}),
            ...(partial.RecentThreads ? { RecentThreads: [...partial.RecentThreads] } : {}),
            ...(partial.RecentNotifications ? { RecentNotifications: [...partial.RecentNotifications] } : {}),
        };
        const shouldClearInboxAvailability =
            ('InboxAvailable' in partial && partial.InboxAvailable === undefined) ||
            (partial.ConnectionStatus === 'disconnected' && partial.InboxAvailable === undefined);
        if (shouldClearInboxAvailability) {
            const { InboxAvailable: _dropped, ...withoutInbox } = merged;
            this.summary = withoutInbox;
        } else {
            this.summary = merged;
        }
        return this.CompanionSummary;
    }

    /**
     * Creates (if needed) and displays the always-on-top Floating Realtime Mini-Bar positioned
     * cleanly at the bottom-center of the primary display work area.
     */
    public async Show(initialPatch?: Partial<RealtimeMiniBarState>): Promise<ElectronBrowserWindow> {
        const wasActive = this.state.Active;
        if (initialPatch) {
            const nextActive = initialPatch.Active ?? true;
            const nextStartedAt = !nextActive
                ? undefined
                : !wasActive
                  ? (initialPatch.StartedAtEpochMs ?? Date.now())
                  : (initialPatch.StartedAtEpochMs ?? this.state.StartedAtEpochMs ?? Date.now());
            this.state = normalizeMiniBarState({
                ...this.state,
                ...initialPatch,
                Active: nextActive,
                StartedAtEpochMs: nextStartedAt,
                ...(!this.desktopControlEnabled
                    ? { DesktopControlAvailable: false, DesktopControlActive: false }
                    : {}),
            });
        } else if (!this.state.Active) {
            this.state = normalizeMiniBarState({
                ...this.state,
                Active: true,
                Status: this.state.Status === 'disconnected' ? 'connected' : this.state.Status,
                StartedAtEpochMs: Date.now(),
            });
        }

        const win = await this.ensureMiniBarWindow();
        win.Send('mj:companion:minibar-state-changed', SerializeRealtimeMiniBarState(this.state));
        win.Show();
        this.onStateChanged?.(this.CurrentState);
        return win;
    }

    /**
     * Updates the live realtime session state, automatically showing the Floating Mini-Bar
     * when `Active` becomes `true` and hiding it when `Active` becomes `false`.
     */
    public async UpdateState(patch: Partial<RealtimeMiniBarState>): Promise<RealtimeMiniBarState> {
        const wasActive = this.state.Active;
        const nextActive = patch.Active ?? this.state.Active;
        const nextStartedAt = !nextActive
            ? undefined
            : !wasActive
              ? (patch.StartedAtEpochMs ?? Date.now())
              : (patch.StartedAtEpochMs ?? this.state.StartedAtEpochMs ?? Date.now());
        this.state = normalizeMiniBarState({
            ...this.state,
            ...patch,
            Active: nextActive,
            StartedAtEpochMs: nextStartedAt,
            ...(!this.desktopControlEnabled
                ? { DesktopControlAvailable: false, DesktopControlActive: false }
                : {}),
        });

        if (this.state.Active && (!wasActive || !this.IsVisible)) {
            await this.Show(this.state);
            return this.CurrentState;
        }

        if (!this.state.Active && this.IsVisible) {
            this.Hide();
        } else if (this.MiniBarWindow) {
            this.MiniBarWindow.Send(
                'mj:companion:minibar-state-changed',
                SerializeRealtimeMiniBarState(this.state)
            );
        }

        this.onStateChanged?.(this.CurrentState);
        return this.CurrentState;
    }

    /** Hides the Floating Realtime Mini-Bar without destroying its cached state. */
    public Hide(): void {
        if (this.MiniBarWindow) {
            this.MiniBarWindow.Hide();
        }
    }

    /** Dispatches an interactive button action from the Floating Realtime Mini-Bar. */
    public async DispatchAction(action: RealtimeMiniBarActionType): Promise<RealtimeMiniBarState> {
        if (action === 'toggle-mic') {
            this.state = normalizeMiniBarState({
                ...this.state,
                MicrophoneEnabled: !this.state.MicrophoneEnabled,
            });
        } else if (action === 'toggle-camera') {
            this.state = normalizeMiniBarState({
                ...this.state,
                CameraEnabled: !this.state.CameraEnabled,
            });
        } else if (action === 'toggle-desktop-control') {
            if (!this.desktopControlEnabled) {
                this.state = normalizeMiniBarState({
                    ...this.state,
                    DesktopControlAvailable: false,
                    DesktopControlActive: false,
                });
                return this.CurrentState;
            }
            this.state = normalizeMiniBarState({
                ...this.state,
                DesktopControlActive: !this.state.DesktopControlActive,
            });
        } else if (action === 'expand-main') {
            await this.onExpandMainWindow?.();
        } else if (action === 'hang-up') {
            this.state = normalizeMiniBarState({
                ...this.state,
                Active: false,
                Status: 'disconnected',
                ScreenShareEnabled: false,
                CameraEnabled: false,
                DesktopControlActive: false,
                AudioLevel: 0,
                StartedAtEpochMs: undefined,
            });
            this.Hide();
        }

        if (this.MiniBarWindow) {
            this.MiniBarWindow.Send(
                'mj:companion:minibar-state-changed',
                SerializeRealtimeMiniBarState(this.state)
            );
        }
        this.onStateChanged?.(this.CurrentState);
        await this.onAction?.(action);
        return this.CurrentState;
    }

    /** Destroys the Floating Realtime Mini-Bar window and resets state. */
    public Dispose(): void {
        if (this.miniBarWindow && !this.miniBarWindow.IsDestroyed()) {
            this.miniBarWindow.Destroy();
        }
        this.miniBarWindow = null;
        this.state = CreateInitialRealtimeMiniBarState();
    }

    private async ensureMiniBarWindow(): Promise<ElectronBrowserWindow> {
        if (this.miniBarWindow && !this.miniBarWindow.IsDestroyed()) {
            return this.miniBarWindow;
        }
        const bounds = this.computeDefaultBounds();
        const win = this.windowFactory.CreateWindow({
            Title: `${this.appName} Realtime Mini-Bar`,
            Width: bounds.Width,
            Height: bounds.Height,
            X: bounds.X,
            Y: bounds.Y,
            Frame: false,
            Transparent: true,
            HasShadow: false,
            AlwaysOnTop: true,
            AlwaysOnTopLevel: 'floating',
            SkipTaskbar: true,
            Resizable: false,
            Show: false,
            WebPreferences: BuildPreloadWebPreferences(this.preloadScriptPath),
        });
        win.On('closed', () => {
            this.miniBarWindow = null;
        });
        await win.LoadURL(this.miniBarUrl);
        this.miniBarWindow = win;
        return win;
    }

    private computeDefaultBounds(): DisplayBounds {
        const work = this.screenHost.GetPrimaryDisplay().WorkArea;
        const width = Math.min(DEFAULT_MINI_BAR_WIDTH, work.Width);
        const height = DEFAULT_MINI_BAR_HEIGHT;
        const x = Math.round(work.X + (work.Width - width) / 2);
        const y = Math.round(work.Y + work.Height - height - DEFAULT_MINI_BAR_BOTTOM_OFFSET);
        return {
            X: x,
            Y: Math.max(work.Y, y),
            Width: width,
            Height: height,
            DisplayId: this.screenHost.GetPrimaryDisplay().Id,
        };
    }
}

function clampAudioLevel(level: number): number {
    if (!Number.isFinite(level)) {
        return 0;
    }
    return Math.min(1, Math.max(0, level));
}

function normalizeMiniBarState(state: RealtimeMiniBarState): RealtimeMiniBarState {
    return {
        ...state,
        AudioLevel: clampAudioLevel(state.AudioLevel),
    };
}

function serializeCompanionRecentItem(item: CompanionRecentItem): JsonObject {
    const obj: JsonObject = {
        Id: item.Id,
        Kind: item.Kind,
        Title: item.Title,
    };
    const optionalStringFields: ReadonlyArray<readonly [string, string | undefined]> = [
        ['Subtitle', item.Subtitle],
        ['EntityName', item.EntityName],
        ['RecordKey', item.RecordKey],
        ['ConversationId', item.ConversationId],
        ['MessageId', item.MessageId],
        ['DashboardId', item.DashboardId],
        ['ApprovalId', item.ApprovalId],
        ['AppSlug', item.AppSlug],
        ['InboxThreadKey', item.InboxThreadKey],
        ['DeepLinkUrl', item.DeepLinkUrl],
        ['NotificationId', item.NotificationId],
        ['Priority', item.Priority],
        ['CreatedAt', item.CreatedAt],
        ['InboxPath', item.InboxPath],
        ['TargetWebPath', item.TargetWebPath],
        ['IconClass', item.IconClass],
        ['AccentColor', item.AccentColor],
        ['CategoryLabel', item.CategoryLabel],
        ['SourceLabel', item.SourceLabel],
        ['ChannelLabel', item.ChannelLabel],
        ['ResourceTypeId', item.ResourceTypeId],
        ['ResourceTypeName', item.ResourceTypeName],
        ['ResourceRecordId', item.ResourceRecordId],
        ['ResourceConfiguration', item.ResourceConfiguration],
    ];
    for (const [key, value] of optionalStringFields) {
        if (value !== undefined) {
            obj[key] = value;
        }
    }
    if (item.NeedsAction !== undefined) {
        obj.NeedsAction = item.NeedsAction;
    }
    if (item.IsUnread !== undefined) {
        obj.IsUnread = item.IsUnread;
    }
    return obj;
}
