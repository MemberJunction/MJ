/**
 * @fileoverview OS Menu Bar / System Tray Notetaker capture controller, Floating Scratchpad HUD,
 * global shortcut toggle, meeting-start actionable notifications, and dual-track bot-free
 * audio capture orchestration for `@memberjunction/desktop-app` (Master Plan §8).
 */

import type { JsonObject, RuntimeValue } from '@memberjunction/interactive-component-types';
import type {
    DesktopAudioLevelEvent,
    DesktopAudioShardEvent,
    DesktopStateStore,
    DisplayBounds,
    ElectronAudioCaptureHost,
    ElectronGlobalShortcutHost,
    ElectronTrayHost,
} from '../contracts/electron-host.js';
import type { DesktopNotificationManager } from './notifications-and-deeplinks.js';
import type { PinnedDesktopWidgetsManager } from './tray-and-pinned-widgets.js';

/** Default global hotkey summoning the always-on-top Floating Scratchpad HUD without colliding with OS/browser shortcuts (e.g. Finder/Chrome Cmd/Ctrl+Shift+N). */
export const DEFAULT_NOTETAKER_HUD_SHORTCUT = 'CommandOrControl+Alt+Shift+N';
/** Stable placement ID for the Floating Scratchpad HUD pinned desktop widget. */
export const NOTETAKER_SCRATCHPAD_HUD_PLACEMENT_ID = 'notetaker-scratchpad-hud';
/** Default {@link DesktopStateStore} key persisting standalone Notetaker scratchpad notes across restarts. */
export const DEFAULT_NOTETAKER_SCRATCHPAD_STORAGE_KEY = 'mj-desktop-notetaker-scratchpad';

/** Sanitizes a workspace partition identifier into a filesystem-safe Notetaker scope suffix. */
export function SanitizeNotetakerScopeKey(rawScopeKey: string): string {
    const trimmed = typeof rawScopeKey === 'string' ? rawScopeKey.trim() : '';
    const collapsed = trimmed.replace(/[^A-Za-z0-9_-]+/g, '-');
    let start = 0;
    let end = collapsed.length;
    while (start < end && collapsed[start] === '-') {
        start++;
    }
    while (end > start && collapsed[end - 1] === '-') {
        end--;
    }
    const sanitized = collapsed.slice(start, end);
    if (!sanitized) {
        throw new Error(`Invalid Notetaker workspace scope key "${rawScopeKey}".`);
    }
    return sanitized;
}

/**
 * Builds the deterministic {@link DesktopStateStore} key for standalone scratchpad notes.
 * Connected workspaces are isolated by `PartitionId` (`<baseKey>.<sanitizedPartitionId>`);
 * the unconnected local shell uses the dedicated `<baseKey>` key.
 */
export function BuildScopedNotetakerScratchpadKey(
    scopeKey: string | null | undefined,
    baseKey: string = DEFAULT_NOTETAKER_SCRATCHPAD_STORAGE_KEY
): string {
    if (scopeKey === null || scopeKey === undefined) {
        return baseKey;
    }
    const trimmed = scopeKey.trim();
    if (!trimmed) {
        return baseKey;
    }
    return `${baseKey}.${SanitizeNotetakerScopeKey(trimmed)}`;
}

/** Permitted disclosure methods matching `MJ: Notetaker Sessions.DisclosureMethod`. */
export type DesktopNotetakerDisclosureMethod =
    | 'Posted To Meeting'
    | 'Calendar Invite Notice'
    | 'In-Person Written Notice'
    | 'Spoken Notice Confirmed By Owner'
    | 'Automated Call Announcement';

export type DesktopNotetakerCaptureStatus = 'idle' | 'starting' | 'recording' | 'paused' | 'stopping';

/** Timestamped human scratchpad note anchored to the live recording clock. */
export interface DesktopScratchpadAnchor {
    readonly AnchorId: string;
    readonly NoteLine: string;
    readonly RecordingOffsetMs: number;
    readonly AnchoredAtIso: string;
}

/** Upcoming calendar meeting candidate surfaced in the OS menu-bar / tray popover. */
export interface DesktopUpcomingMeetingOption {
    readonly CalendarEventLinkId: string;
    readonly Title: string;
    readonly StartsAtIso: string;
    readonly EndsAtIso: string;
}

/** Mandatory disclosure confirmation payload required before capture starts. */
export interface DesktopNotetakerDisclosureConfirmation {
    readonly DisclosureMethod: DesktopNotetakerDisclosureMethod;
    readonly DisclosureNoticeText: string;
    readonly DisclosurePostedAt: Date;
}

/** Input to {@link DesktopNotetakerController.StartCapture}. */
export interface DesktopNotetakerStartRequest {
    readonly SessionId: string;
    readonly Title: string;
    readonly NotetakerTypeCode?: string;
    readonly TemplateId?: string | null;
    readonly CalendarEventLinkId?: string | null;
    readonly CaptureMic?: boolean;
    readonly CaptureSystemLoopback?: boolean;
    readonly Disclosure: DesktopNotetakerDisclosureConfirmation;
    /** Explicitly forbidden in this epic — always refused when `true`. */
    readonly BotJoin?: boolean;
}

/** Immutable snapshot of the desktop notetaker state broadcast to the tray popover & HUD. */
export interface DesktopNotetakerStateSnapshot {
    readonly Status: DesktopNotetakerCaptureStatus;
    readonly SessionId: string | null;
    readonly Title: string | null;
    readonly NotetakerTypeCode: string;
    readonly TemplateId: string | null;
    readonly CaptureMic: boolean;
    readonly CaptureSystemLoopback: boolean;
    readonly ElapsedMs: number;
    readonly MicLevel: number;
    readonly SystemLevel: number;
    readonly ShardsUploaded: number;
    readonly ScratchpadHudVisible: boolean;
    readonly AnchorCount: number;
    readonly Anchors: readonly DesktopScratchpadAnchor[];
    readonly DisclosureMethod: DesktopNotetakerDisclosureMethod | null;
    readonly DisclosurePostedAtIso: string | null;
}

/** Configuration options for {@link DesktopNotetakerController}. */
export interface DesktopNotetakerControllerOptions {
    readonly AudioCaptureHost: ElectronAudioCaptureHost;
    readonly TrayHost: ElectronTrayHost;
    readonly PinnedWidgetsManager: PinnedDesktopWidgetsManager;
    readonly ShortcutHost: ElectronGlobalShortcutHost;
    readonly NotificationManager: DesktopNotificationManager;
    /** Optional persistent store for standalone scratchpad notes added while idle. */
    readonly StateStore?: DesktopStateStore;
    /** Optional storage key override for standalone scratchpad notes. */
    readonly ScratchpadStorageKey?: string;
    /** Optional initial workspace partition scope key isolating standalone notes per workspace. */
    readonly InitialScopeKey?: string | null;
    /** Active brand display name used in tray tooltips. */
    readonly AppName?: string;
    /** Active custom URL scheme used in actionable meeting notifications (default `'mj'`). */
    readonly ProtocolScheme?: string;
    readonly HudShortcutAccelerator?: string;
    readonly HudDefaultBounds?: DisplayBounds;
    readonly OnUploadShard: (event: DesktopAudioShardEvent) => Promise<void> | void;
    readonly OnScratchpadAnchorAdded?: (sessionId: string, anchor: DesktopScratchpadAnchor) => Promise<void> | void;
    readonly OnStateChanged?: (snapshot: DesktopNotetakerStateSnapshot) => void;
    readonly Now?: () => Date;
}

/**
 * Coordinates desktop OS-level Notetaker UX across macOS menu bar (`NSStatusItem`), Windows
 * System Tray, and Linux AppIndicator without requiring a meeting bot.
 */
export class DesktopNotetakerController {
    private readonly audioHost: ElectronAudioCaptureHost;
    private readonly trayHost: ElectronTrayHost;
    private readonly pinnedWidgets: PinnedDesktopWidgetsManager;
    private readonly shortcutHost: ElectronGlobalShortcutHost;
    private readonly notifications: DesktopNotificationManager;
    private readonly stateStore?: DesktopStateStore;
    private readonly scratchpadStorageKey: string;
    private readonly appName: string;
    private readonly protocolScheme: string;
    private readonly hudShortcut: string;
    private readonly hudBounds: DisplayBounds;
    private readonly onUploadShard: DesktopNotetakerControllerOptions['OnUploadShard'];
    private readonly onScratchpadAnchorAdded?: DesktopNotetakerControllerOptions['OnScratchpadAnchorAdded'];
    private readonly onStateChanged?: DesktopNotetakerControllerOptions['OnStateChanged'];
    private readonly nowFn: () => Date;

    private status: DesktopNotetakerCaptureStatus = 'idle';
    private sessionId: string | null = null;
    private title: string | null = null;
    private notetakerTypeCode = 'Standard';
    private templateId: string | null = null;
    private captureMic = true;
    private captureSystemLoopback = true;
    private startedAtMs: number | null = null;
    private accumulatedPauseMs = 0;
    private pausedAtMs: number | null = null;
    private micLevel = 0;
    private systemLevel = 0;
    private shardsUploaded = 0;
    private hudVisible = false;
    private togglingHud = false;
    private unsubscribePinnedWidgetChanges?: () => void;
    private disclosureMethod: DesktopNotetakerDisclosureMethod | null = null;
    private disclosurePostedAt: Date | null = null;
    private readonly standaloneAnchors: DesktopScratchpadAnchor[] = [];
    private readonly sessionAnchors: DesktopScratchpadAnchor[] = [];
    private readonly pendingStoreOps = new Map<string, Promise<void>>();
    private activeScopeKey: string | null = null;
    private scopeVersion = 0;
    private activeLoad: { readonly Version: number; readonly Promise: Promise<void> } | null = null;
    private persistedAnchorsLoaded = false;
    private shortcutRegistered = false;
    private anchorSeq = 0;
    private sessionGeneration = 0;
    private pendingAudioStart: Promise<void> | null = null;
    private pendingStop: Promise<DesktopNotetakerStateSnapshot> | null = null;

    constructor(options: DesktopNotetakerControllerOptions) {
        this.audioHost = options.AudioCaptureHost;
        this.trayHost = options.TrayHost;
        this.pinnedWidgets = options.PinnedWidgetsManager;
        this.shortcutHost = options.ShortcutHost;
        this.notifications = options.NotificationManager;
        this.stateStore = options.StateStore;
        this.scratchpadStorageKey = options.ScratchpadStorageKey?.trim() || DEFAULT_NOTETAKER_SCRATCHPAD_STORAGE_KEY;
        this.activeScopeKey = normalizeNotetakerScopeKey(options.InitialScopeKey);
        this.appName = options.AppName?.trim() || 'MemberJunction';
        this.protocolScheme = options.ProtocolScheme?.trim().toLowerCase() || 'mj';
        this.hudShortcut = options.HudShortcutAccelerator ?? DEFAULT_NOTETAKER_HUD_SHORTCUT;
        this.hudBounds = options.HudDefaultBounds ?? { X: 80, Y: 80, Width: 360, Height: 460 };
        this.onUploadShard = options.OnUploadShard;
        this.onScratchpadAnchorAdded = options.OnScratchpadAnchorAdded;
        this.onStateChanged = options.OnStateChanged;
        this.nowFn = options.Now ?? (() => new Date());
        if (typeof this.pinnedWidgets.OnWidgetChanged === 'function') {
            this.unsubscribePinnedWidgetChanges = this.pinnedWidgets.OnWidgetChanged((placementId) => {
                if (placementId !== NOTETAKER_SCRATCHPAD_HUD_PLACEMENT_ID) {
                    return;
                }
                const liveVisible = this.isScratchpadHudVisible();
                const changed = liveVisible !== this.hudVisible;
                this.hudVisible = liveVisible;
                if (!this.togglingHud && changed) {
                    this.emitState();
                }
            });
        }
    }

    /** Registers the global hotkey that toggles the always-on-top Floating Scratchpad HUD. */
    public RegisterGlobalShortcut(): boolean {
        if (this.shortcutRegistered) {
            return true;
        }
        this.shortcutRegistered = this.shortcutHost.Register(this.hudShortcut, () => {
            void this.ToggleScratchpadHud();
        });
        return this.shortcutRegistered;
    }

    /** Active workspace partition scope key isolating scratchpad notes, or `null` for the unconnected shell. */
    public get ActiveScope(): string | null {
        return this.activeScopeKey;
    }

    /**
     * Switches the active workspace scope synchronously (clearing in-memory anchors and emitting
     * cleared state immediately so an open HUD refreshes before a new origin becomes trusted),
     * then asynchronously loads the new scope's persisted notes with stale-load rejection.
     */
    public SetActiveScope(scopeKey: string | null): Promise<void> {
        const nextScope = normalizeNotetakerScopeKey(scopeKey);
        if (nextScope === this.activeScopeKey) {
            if (this.persistedAnchorsLoaded) {
                return Promise.resolve();
            }
            const currentVersion = this.scopeVersion;
            return this.LoadPersistedAnchors().then(() => {
                if (this.scopeVersion === currentVersion) {
                    this.emitState();
                }
            });
        }
        this.scopeVersion += 1;
        const targetVersion = this.scopeVersion;
        this.activeScopeKey = nextScope;
        this.standaloneAnchors.length = 0;
        this.sessionAnchors.length = 0;
        this.anchorSeq = 0;
        this.persistedAnchorsLoaded = false;
        this.activeLoad = null;
        this.emitState();

        return this.LoadPersistedAnchors().then(() => {
            if (this.scopeVersion === targetVersion) {
                this.emitState();
            }
        });
    }

    /**
     * Deletes persisted standalone scratchpad notes for the given workspace scope key (serialized
     * behind any in-flight write for that key). If the scope is currently active, clears in-memory
     * anchors and notifies listeners immediately.
     */
    public async ClearScopeStorage(scopeKey: string | null): Promise<void> {
        const normalized = normalizeNotetakerScopeKey(scopeKey);
        const storageKey = this.resolveStorageKey(normalized);
        if (normalized === this.activeScopeKey) {
            this.scopeVersion += 1;
            this.standaloneAnchors.length = 0;
            this.sessionAnchors.length = 0;
            this.anchorSeq = 0;
            this.persistedAnchorsLoaded = true;
            this.activeLoad = null;
            this.emitState();
        }
        if (!this.stateStore) {
            return;
        }
        await this.enqueueStoreOp(storageKey, async () => {
            await this.stateStore?.DeleteItem(storageKey);
        });
    }

    /** Loads persisted standalone scratchpad notes for the active scope from {@link DesktopStateStore} (idempotent). */
    public async LoadPersistedAnchors(): Promise<readonly DesktopScratchpadAnchor[]> {
        if (this.persistedAnchorsLoaded) {
            return this.GetScratchpadAnchors();
        }
        if (!this.stateStore) {
            this.persistedAnchorsLoaded = true;
            return this.GetScratchpadAnchors();
        }
        const capturedVersion = this.scopeVersion;
        if (this.activeLoad && this.activeLoad.Version === capturedVersion) {
            await this.activeLoad.Promise;
            return this.GetScratchpadAnchors();
        }
        const capturedKey = this.resolveStorageKey(this.activeScopeKey);
        const loadPromise = this.performScopedAnchorLoad(capturedVersion, capturedKey);
        this.activeLoad = { Version: capturedVersion, Promise: loadPromise };
        try {
            await loadPromise;
        } finally {
            if (this.activeLoad?.Version === capturedVersion) {
                this.activeLoad = null;
            }
        }
        return this.GetScratchpadAnchors();
    }

    /** Returns all current scratchpad notes (persisted standalone notes + active session anchors). */
    public GetScratchpadAnchors(): readonly DesktopScratchpadAnchor[] {
        return [...this.standaloneAnchors, ...this.sessionAnchors];
    }

    /** Returns the current immutable state snapshot. */
    public GetState(): DesktopNotetakerStateSnapshot {
        const anchors = this.GetScratchpadAnchors();
        return {
            Status: this.status,
            SessionId: this.sessionId,
            Title: this.title,
            NotetakerTypeCode: this.notetakerTypeCode,
            TemplateId: this.templateId,
            CaptureMic: this.captureMic,
            CaptureSystemLoopback: this.captureSystemLoopback,
            ElapsedMs: this.computeElapsedMs(),
            MicLevel: this.micLevel,
            SystemLevel: this.systemLevel,
            ShardsUploaded: this.shardsUploaded,
            ScratchpadHudVisible: this.isScratchpadHudVisible(),
            AnchorCount: anchors.length,
            Anchors: anchors,
            DisclosureMethod: this.disclosureMethod,
            DisclosurePostedAtIso: this.disclosurePostedAt ? this.disclosurePostedAt.toISOString() : null,
        };
    }

    /** Serializes {@link GetState} as a JSON-safe object for Electron IPC responses/events. */
    public GetSerializableState(options: { readonly IncludeAnchors?: boolean } = {}): JsonObject {
        const s = this.GetState();
        const includeAnchors = options.IncludeAnchors !== false;
        return {
            Status: s.Status,
            SessionId: s.SessionId,
            Title: s.Title,
            NotetakerTypeCode: s.NotetakerTypeCode,
            TemplateId: s.TemplateId,
            CaptureMic: s.CaptureMic,
            CaptureSystemLoopback: s.CaptureSystemLoopback,
            ElapsedMs: s.ElapsedMs,
            MicLevel: s.MicLevel,
            SystemLevel: s.SystemLevel,
            ShardsUploaded: s.ShardsUploaded,
            ScratchpadHudVisible: s.ScratchpadHudVisible,
            AnchorCount: s.AnchorCount,
            ...(includeAnchors ? { Anchors: s.Anchors.map(serializeScratchpadAnchor) } : {}),
            DisclosureMethod: s.DisclosureMethod,
            DisclosurePostedAtIso: s.DisclosurePostedAtIso,
        };
    }

    /**
     * Starts dual-track bot-free desktop capture after verifying mandatory disclosure and
     * OS audio permissions.
     */
    public async StartCapture(request: DesktopNotetakerStartRequest): Promise<DesktopNotetakerStateSnapshot> {
        if (request.BotJoin === true) {
            throw new Error('Bot-join capture is forbidden; desktop Notetaker uses local dual-track audio capture.');
        }
        if (this.status !== 'idle') {
            throw new Error(`Notetaker capture is already active (status: ${this.status}).`);
        }
        if (!request.SessionId.trim()) {
            throw new Error('SessionId is required to start desktop Notetaker capture.');
        }
        const noticeText = request.Disclosure?.DisclosureNoticeText?.trim() ?? '';
        const postedAt = request.Disclosure?.DisclosurePostedAt;
        if (!request.Disclosure?.DisclosureMethod || !noticeText || !(postedAt instanceof Date) || Number.isNaN(postedAt.getTime())) {
            throw new Error('Mandatory disclosure confirmation (method, notice text, and posted timestamp) is required before starting capture.');
        }

        const captureMic = request.CaptureMic ?? true;
        const captureSystem = request.CaptureSystemLoopback ?? true;
        if (!captureMic && !captureSystem) {
            throw new Error('At least one audio track (Mic or System loopback) must be enabled.');
        }

        const generation = ++this.sessionGeneration;
        this.status = 'starting';

        let perms: { readonly MicGranted: boolean; readonly SystemAudioGranted: boolean };
        try {
            perms = await this.audioHost.CheckPermissions();
        } catch (err) {
            if (this.sessionGeneration === generation && this.status === 'starting') {
                this.status = 'idle';
            }
            throw err;
        }

        if (this.sessionGeneration !== generation || this.status !== 'starting') {
            throw new Error('Notetaker capture start was cancelled.');
        }

        if (captureMic && !perms.MicGranted) {
            this.status = 'idle';
            throw new Error('Microphone permission is required to capture the Mic track.');
        }
        if (captureSystem && !perms.SystemAudioGranted) {
            this.status = 'idle';
            throw new Error('System audio loopback permission is required to capture the System track.');
        }

        this.sessionId = request.SessionId.trim();
        this.title = request.Title.trim() || 'Meeting Notes';
        this.notetakerTypeCode = request.NotetakerTypeCode?.trim() || 'Standard';
        this.templateId = request.TemplateId ?? null;
        this.captureMic = captureMic;
        this.captureSystemLoopback = captureSystem;
        this.disclosureMethod = request.Disclosure.DisclosureMethod;
        this.disclosurePostedAt = postedAt;
        this.startedAtMs = this.nowFn().getTime();
        this.accumulatedPauseMs = 0;
        this.pausedAtMs = null;
        this.micLevel = 0;
        this.systemLevel = 0;
        this.shardsUploaded = 0;
        this.sessionAnchors.length = 0;

        const startPromise = this.audioHost.StartCapture({
            SessionId: this.sessionId,
            CaptureMic: captureMic,
            CaptureSystemLoopback: captureSystem,
            OnShard: async (event) => {
                if (this.sessionGeneration !== generation) {
                    return;
                }
                if (!this.disclosurePostedAt || event.RecordedAt.getTime() < this.disclosurePostedAt.getTime()) {
                    throw new Error('Refused shard recorded before mandatory disclosure timestamp.');
                }
                await this.onUploadShard(event);
                if (this.sessionGeneration !== generation) {
                    return;
                }
                this.shardsUploaded += 1;
                this.syncTrayIndicator();
                this.emitState();
            },
            OnLevel: (levelEvent: DesktopAudioLevelEvent) => {
                if (this.sessionGeneration !== generation) {
                    return;
                }
                const clamped = Math.max(0, Math.min(1, levelEvent.Level));
                if (levelEvent.Track === 'Mic') {
                    this.micLevel = clamped;
                } else {
                    this.systemLevel = clamped;
                }
                this.syncTrayIndicator();
            },
        });
        this.pendingAudioStart = startPromise;

        try {
            await startPromise;
        } catch (err) {
            if (this.sessionGeneration === generation && this.status === 'starting') {
                this.resetSessionState();
            }
            throw err;
        } finally {
            if (this.pendingAudioStart === startPromise) {
                this.pendingAudioStart = null;
            }
        }

        if (this.sessionGeneration !== generation || this.status !== 'starting') {
            throw new Error('Notetaker capture was stopped while starting.');
        }

        this.status = 'recording';
        this.syncTrayIndicator();
        this.emitState();
        return this.GetState();
    }

    /** Pauses active capture without closing the session. */
    public async PauseCapture(): Promise<DesktopNotetakerStateSnapshot> {
        if (this.status !== 'recording') {
            throw new Error(`Cannot pause capture from status '${this.status}'.`);
        }
        const generation = this.sessionGeneration;
        await this.audioHost.PauseCapture();
        if (this.sessionGeneration !== generation || this.status !== 'recording') {
            throw new Error(`Cannot pause capture: status changed to '${this.status}'.`);
        }
        this.pausedAtMs = this.nowFn().getTime();
        this.status = 'paused';
        this.syncTrayIndicator();
        this.emitState();
        return this.GetState();
    }

    /** Resumes a paused capture session. */
    public async ResumeCapture(): Promise<DesktopNotetakerStateSnapshot> {
        if (this.status !== 'paused') {
            throw new Error(`Cannot resume capture from status '${this.status}'.`);
        }
        const generation = this.sessionGeneration;
        await this.audioHost.ResumeCapture();
        if (this.sessionGeneration !== generation || this.status !== 'paused') {
            throw new Error(`Cannot resume capture: status changed to '${this.status}'.`);
        }
        if (this.pausedAtMs != null) {
            this.accumulatedPauseMs += Math.max(0, this.nowFn().getTime() - this.pausedAtMs);
            this.pausedAtMs = null;
        }
        this.status = 'recording';
        this.syncTrayIndicator();
        this.emitState();
        return this.GetState();
    }

    /**
     * Stops capture cleanly and returns the tray indicator to idle. Shards that the audio host seals while it stops
     * are still uploaded; the session accepts no more of them once the host has stopped or failed to stop.
     */
    public async StopCapture(): Promise<DesktopNotetakerStateSnapshot> {
        if (this.pendingStop) {
            return this.pendingStop;
        }
        if (this.status === 'idle') {
            return this.GetState();
        }
        const stopOp = (async (): Promise<DesktopNotetakerStateSnapshot> => {
            this.status = 'stopping';
            this.emitState();
            await this.pendingAudioStart?.catch(() => undefined);
            try {
                await this.audioHost.StopCapture();
            } finally {
                this.sessionGeneration += 1;
            }
            this.status = 'idle';
            this.micLevel = 0;
            this.systemLevel = 0;
            this.startedAtMs = null;
            this.pausedAtMs = null;
            this.accumulatedPauseMs = 0;
            this.syncTrayIndicator();
            this.emitState();
            return this.GetState();
        })();
        this.pendingStop = stopOp;
        try {
            return await stopOp;
        } finally {
            if (this.pendingStop === stopOp) {
                this.pendingStop = null;
            }
        }
    }

    /** Toggles the always-on-top Floating Scratchpad HUD via {@link PinnedDesktopWidgetsManager}. */
    public async ToggleScratchpadHud(): Promise<boolean> {
        const currentlyVisible = this.isScratchpadHudVisible();
        this.togglingHud = true;
        try {
            if (currentlyVisible) {
                await this.pinnedWidgets.UnpinWidget(NOTETAKER_SCRATCHPAD_HUD_PLACEMENT_ID);
                this.hudVisible = false;
            } else {
                await this.pinnedWidgets.PinWidget({
                    PlacementId: NOTETAKER_SCRATCHPAD_HUD_PLACEMENT_ID,
                    ComponentName: 'Core.NotetakerScratchpadHud',
                    Title: this.title ? `Notes: ${this.title}` : 'Notetaker Scratchpad',
                    SurfaceKind: 'desktop-widget',
                    SizeClass: 'md',
                    PinMode: 'floating-hud',
                    Bounds: this.hudBounds,
                    Settings: {
                        sessionId: this.sessionId,
                        captureStatus: this.status,
                    },
                });
                this.hudVisible = true;
            }
            const nextVisible = this.isScratchpadHudVisible();
            this.hudVisible = nextVisible;
            this.emitState();
            return nextVisible;
        } finally {
            this.togglingHud = false;
        }
    }

    /**
     * Records a timestamped human scratchpad note. When a native capture session is active,
     * anchors the note to the live recording clock; otherwise stores and persists a standalone
     * scratchpad note at offset `0` so the Floating Scratchpad HUD survives restarts and failed
     * capture starts.
     */
    public async AddScratchpadAnchor(noteLine: string): Promise<DesktopScratchpadAnchor> {
        const trimmed = noteLine.trim();
        if (!trimmed) {
            throw new Error('Scratchpad note line cannot be empty.');
        }
        const capturedVersion = this.scopeVersion;
        if (!this.persistedAnchorsLoaded && this.stateStore) {
            await this.LoadPersistedAnchors();
        }
        if (this.scopeVersion !== capturedVersion) {
            throw new Error('Notetaker workspace scope changed before scratchpad note could be saved.');
        }
        const isCapturing = Boolean(this.sessionId && (this.status === 'recording' || this.status === 'paused'));
        const anchorScopeId = isCapturing && this.sessionId ? this.sessionId : 'scratchpad';
        this.anchorSeq += 1;
        const anchor: DesktopScratchpadAnchor = {
            AnchorId: `anchor-${anchorScopeId}-${this.anchorSeq}`,
            NoteLine: trimmed,
            RecordingOffsetMs: isCapturing ? this.computeElapsedMs() : 0,
            AnchoredAtIso: this.nowFn().toISOString(),
        };
        if (isCapturing) {
            this.sessionAnchors.push(anchor);
        } else {
            this.standaloneAnchors.push(anchor);
            const targetStorageKey = this.resolveStorageKey(this.activeScopeKey);
            const serialized = JSON.stringify(this.standaloneAnchors.map(serializeScratchpadAnchor));
            await this.persistStandaloneAnchorsToKey(targetStorageKey, serialized);
        }
        if (this.scopeVersion === capturedVersion) {
            if (this.onScratchpadAnchorAdded) {
                await this.onScratchpadAnchorAdded(anchorScopeId, anchor);
            }
            if (this.scopeVersion === capturedVersion) {
                this.emitState();
            }
        }
        return anchor;
    }

    /**
     * Dispatches an actionable OS notification when a scheduled meeting starts, offering one-click
     * *Start Notes* (`mj://notetaker/<calendarEventLinkId>`) or *Dismiss*.
     */
    public NotifyMeetingStarting(meeting: DesktopUpcomingMeetingOption): boolean {
        const deepLink = `${this.protocolScheme}://notetaker/${encodeURIComponent(meeting.CalendarEventLinkId)}`;
        const res = this.notifications.ShowNotification({
            Title: `Meeting starting: ${meeting.Title}`,
            Body: 'Start private notes with mandatory disclosure confirmation?',
            Tag: `notetaker-meeting-${meeting.CalendarEventLinkId}`,
            ClickDeepLinkUrl: deepLink,
            Actions: [
                {
                    Label: 'Start Notes',
                    ActionId: 'notetaker:start',
                    DeepLinkUrl: deepLink,
                },
                {
                    Label: 'Dismiss',
                    ActionId: 'notetaker:dismiss',
                },
            ],
        });
        return res.Delivered;
    }

    /** Cleans up global shortcuts, pinned widget subscriptions, and resets tray state. */
    public Dispose(): void {
        if (this.unsubscribePinnedWidgetChanges) {
            this.unsubscribePinnedWidgetChanges();
            this.unsubscribePinnedWidgetChanges = undefined;
        }
        if (this.shortcutRegistered) {
            this.shortcutHost.Unregister(this.hudShortcut);
            this.shortcutRegistered = false;
        }
    }

    private resetSessionState(): void {
        this.status = 'idle';
        this.sessionId = null;
        this.title = null;
        this.templateId = null;
        this.disclosureMethod = null;
        this.disclosurePostedAt = null;
        this.startedAtMs = null;
        this.accumulatedPauseMs = 0;
        this.pausedAtMs = null;
        this.micLevel = 0;
        this.systemLevel = 0;
        this.shardsUploaded = 0;
        this.sessionAnchors.length = 0;
    }

    private isScratchpadHudVisible(): boolean {
        if (typeof this.pinnedWidgets.GetPinnedWidget === 'function') {
            const entry = this.pinnedWidgets.GetPinnedWidget(NOTETAKER_SCRATCHPAD_HUD_PLACEMENT_ID);
            if (!entry) {
                return false;
            }
            if (entry.Window && typeof entry.Window.IsDestroyed === 'function' && entry.Window.IsDestroyed()) {
                return false;
            }
            if (entry.Window && typeof entry.Window.IsVisible === 'function') {
                return entry.Window.IsVisible();
            }
            return true;
        }
        return this.hudVisible;
    }

    private computeElapsedMs(): number {
        if (this.startedAtMs == null) {
            return 0;
        }
        const refMs = this.pausedAtMs ?? this.nowFn().getTime();
        return Math.max(0, refMs - this.startedAtMs - this.accumulatedPauseMs);
    }

    private syncTrayIndicator(): void {
        if (this.status === 'idle') {
            this.trayHost.SetTitle?.('');
            this.trayHost.SetToolTip(`${this.appName} — Notetaker Idle`);
            return;
        }
        const elapsedSec = Math.floor(this.computeElapsedMs() / 1000);
        const mm = String(Math.floor(elapsedSec / 60)).padStart(2, '0');
        const ss = String(elapsedSec % 60).padStart(2, '0');
        const prefix = this.status === 'paused' ? '⏸' : '●';
        this.trayHost.SetTitle?.(`${prefix} ${mm}:${ss}`);
        this.trayHost.SetToolTip(`${this.appName} Notetaker (${this.status}): ${this.title ?? 'Recording'} — ${mm}:${ss}`);
    }

    private resolveStorageKey(scopeKey: string | null = this.activeScopeKey): string {
        return BuildScopedNotetakerScratchpadKey(scopeKey, this.scratchpadStorageKey);
    }

    private async performScopedAnchorLoad(capturedVersion: number, storageKey: string): Promise<void> {
        if (!this.stateStore) {
            return;
        }
        const pendingOp = this.pendingStoreOps.get(storageKey);
        if (pendingOp) {
            await pendingOp.catch(() => undefined);
        }
        if (this.scopeVersion !== capturedVersion) {
            return;
        }
        const raw = await this.stateStore.ReadItem(storageKey);
        if (this.scopeVersion !== capturedVersion) {
            return;
        }
        const restored = parsePersistedAnchorsJson(raw);
        if (restored.length > 0) {
            const existingIds = new Set(this.standaloneAnchors.map((a) => a.AnchorId));
            const merged: DesktopScratchpadAnchor[] = [];
            for (const entry of restored) {
                if (!existingIds.has(entry.AnchorId)) {
                    merged.push(entry);
                }
            }
            merged.push(...this.standaloneAnchors);
            this.standaloneAnchors.length = 0;
            this.standaloneAnchors.push(...merged);
            this.anchorSeq = Math.max(this.anchorSeq, computeNextAnchorSequence(this.standaloneAnchors));
        }
        this.persistedAnchorsLoaded = true;
    }

    private async persistStandaloneAnchorsToKey(storageKey: string, serialized: string): Promise<void> {
        if (!this.stateStore) {
            return;
        }
        await this.enqueueStoreOp(storageKey, async () => {
            await this.stateStore?.WriteItem(storageKey, serialized);
        });
    }

    private enqueueStoreOp(storageKey: string, op: () => Promise<void>): Promise<void> {
        const previous = this.pendingStoreOps.get(storageKey) ?? Promise.resolve();
        const next = previous.catch(() => undefined).then(op);
        const tracked = next.finally(() => {
            if (this.pendingStoreOps.get(storageKey) === tracked) {
                this.pendingStoreOps.delete(storageKey);
            }
        });
        this.pendingStoreOps.set(storageKey, tracked);
        return next;
    }

    private emitState(): void {
        this.onStateChanged?.(this.GetState());
    }
}

function normalizeNotetakerScopeKey(scopeKey: string | null | undefined): string | null {
    if (scopeKey === null || scopeKey === undefined) {
        return null;
    }
    const trimmed = scopeKey.trim();
    return trimmed.length > 0 ? SanitizeNotetakerScopeKey(trimmed) : null;
}

function serializeScratchpadAnchor(anchor: DesktopScratchpadAnchor): JsonObject {
    return {
        AnchorId: anchor.AnchorId,
        NoteLine: anchor.NoteLine,
        RecordingOffsetMs: anchor.RecordingOffsetMs,
        AnchoredAtIso: anchor.AnchoredAtIso,
    };
}

function parsePersistedAnchorsJson(raw: string | null): DesktopScratchpadAnchor[] {
    if (!raw) {
        return [];
    }
    try {
        const parsed: RuntimeValue = JSON.parse(raw);
        if (!Array.isArray(parsed)) {
            return [];
        }
        const out: DesktopScratchpadAnchor[] = [];
        for (const item of parsed) {
            if (typeof item !== 'object' || item === null || Array.isArray(item)) {
                continue;
            }
            const anchorId = Reflect.get(item, 'AnchorId');
            const noteLine = Reflect.get(item, 'NoteLine');
            const offsetMs = Reflect.get(item, 'RecordingOffsetMs');
            const anchoredAtIso = Reflect.get(item, 'AnchoredAtIso');
            if (
                typeof anchorId === 'string' &&
                anchorId.trim().length > 0 &&
                typeof noteLine === 'string' &&
                noteLine.trim().length > 0 &&
                typeof anchoredAtIso === 'string' &&
                anchoredAtIso.trim().length > 0
            ) {
                out.push({
                    AnchorId: anchorId.trim(),
                    NoteLine: noteLine.trim(),
                    RecordingOffsetMs: typeof offsetMs === 'number' && Number.isFinite(offsetMs) && offsetMs >= 0 ? offsetMs : 0,
                    AnchoredAtIso: anchoredAtIso.trim(),
                });
            }
        }
        return out;
    } catch {
        return [];
    }
}

function computeNextAnchorSequence(anchors: readonly DesktopScratchpadAnchor[]): number {
    let maxSeq = anchors.length;
    for (const anchor of anchors) {
        const match = /-(\d+)$/.exec(anchor.AnchorId);
        if (match) {
            const parsed = Number.parseInt(match[1], 10);
            if (Number.isFinite(parsed) && parsed > maxSeq) {
                maxSeq = parsed;
            }
        }
    }
    return maxSeq;
}
