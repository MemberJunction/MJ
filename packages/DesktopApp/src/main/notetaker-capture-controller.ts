/**
 * @fileoverview OS Menu Bar / System Tray Notetaker capture controller, Floating Scratchpad HUD,
 * global shortcut toggle, meeting-start actionable notifications, and dual-track bot-free
 * audio capture orchestration for `@memberjunction/desktop-app` (Master Plan §8).
 */

import type { JsonObject } from '@memberjunction/interactive-component-types';
import type {
    DesktopAudioLevelEvent,
    DesktopAudioShardEvent,
    DisplayBounds,
    ElectronAudioCaptureHost,
    ElectronGlobalShortcutHost,
    ElectronTrayHost,
} from '../contracts/electron-host.js';
import type { DesktopNotificationManager } from './notifications-and-deeplinks.js';
import type { PinnedDesktopWidgetsManager } from './tray-and-pinned-widgets.js';

/** Default global hotkey summoning the always-on-top Floating Scratchpad HUD over any conferencing app. */
export const DEFAULT_NOTETAKER_HUD_SHORTCUT = 'CommandOrControl+Shift+N';
/** Stable placement ID for the Floating Scratchpad HUD pinned desktop widget. */
export const NOTETAKER_SCRATCHPAD_HUD_PLACEMENT_ID = 'notetaker-scratchpad-hud';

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
    private disclosureMethod: DesktopNotetakerDisclosureMethod | null = null;
    private disclosurePostedAt: Date | null = null;
    private readonly anchors: DesktopScratchpadAnchor[] = [];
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
        this.hudShortcut = options.HudShortcutAccelerator ?? DEFAULT_NOTETAKER_HUD_SHORTCUT;
        this.hudBounds = options.HudDefaultBounds ?? { X: 80, Y: 80, Width: 360, Height: 460 };
        this.onUploadShard = options.OnUploadShard;
        this.onScratchpadAnchorAdded = options.OnScratchpadAnchorAdded;
        this.onStateChanged = options.OnStateChanged;
        this.nowFn = options.Now ?? (() => new Date());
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

    /** Returns the current immutable state snapshot. */
    public GetState(): DesktopNotetakerStateSnapshot {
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
            ScratchpadHudVisible: this.hudVisible,
            AnchorCount: this.anchors.length,
            DisclosureMethod: this.disclosureMethod,
            DisclosurePostedAtIso: this.disclosurePostedAt ? this.disclosurePostedAt.toISOString() : null,
        };
    }

    /** Serializes {@link GetState} as a JSON-safe object for Electron IPC responses/events. */
    public GetSerializableState(): JsonObject {
        const s = this.GetState();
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
        this.anchors.length = 0;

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
        if (this.hudVisible) {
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
        this.emitState();
        return this.hudVisible;
    }

    /** Records a timestamped human scratchpad note anchored to the current recording offset. */
    public async AddScratchpadAnchor(noteLine: string): Promise<DesktopScratchpadAnchor> {
        if (!this.sessionId || (this.status !== 'recording' && this.status !== 'paused')) {
            throw new Error('Cannot add a scratchpad anchor when no capture session is active.');
        }
        const trimmed = noteLine.trim();
        if (!trimmed) {
            throw new Error('Scratchpad note line cannot be empty.');
        }
        this.anchorSeq += 1;
        const anchor: DesktopScratchpadAnchor = {
            AnchorId: `anchor-${this.sessionId}-${this.anchorSeq}`,
            NoteLine: trimmed,
            RecordingOffsetMs: this.computeElapsedMs(),
            AnchoredAtIso: this.nowFn().toISOString(),
        };
        this.anchors.push(anchor);
        if (this.onScratchpadAnchorAdded) {
            await this.onScratchpadAnchorAdded(this.sessionId, anchor);
        }
        this.emitState();
        return anchor;
    }

    /**
     * Dispatches an actionable OS notification when a scheduled meeting starts, offering one-click
     * *Start Notes* (`mj://notetaker/<calendarEventLinkId>`) or *Dismiss*.
     */
    public NotifyMeetingStarting(meeting: DesktopUpcomingMeetingOption): boolean {
        const res = this.notifications.ShowNotification({
            Title: `Meeting starting: ${meeting.Title}`,
            Body: 'Start private notes with mandatory disclosure confirmation?',
            Tag: `notetaker-meeting-${meeting.CalendarEventLinkId}`,
            ClickDeepLinkUrl: `mj://notetaker/${encodeURIComponent(meeting.CalendarEventLinkId)}`,
            Actions: [
                {
                    Label: 'Start Notes',
                    ActionId: 'notetaker:start',
                    DeepLinkUrl: `mj://notetaker/${encodeURIComponent(meeting.CalendarEventLinkId)}`,
                },
                {
                    Label: 'Dismiss',
                    ActionId: 'notetaker:dismiss',
                },
            ],
        });
        return res.Delivered;
    }

    /** Cleans up global shortcuts and resets tray state. */
    public Dispose(): void {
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
        this.anchors.length = 0;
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
            this.trayHost.SetToolTip('MemberJunction — Notetaker Idle');
            return;
        }
        const elapsedSec = Math.floor(this.computeElapsedMs() / 1000);
        const mm = String(Math.floor(elapsedSec / 60)).padStart(2, '0');
        const ss = String(elapsedSec % 60).padStart(2, '0');
        const prefix = this.status === 'paused' ? '⏸' : '●';
        this.trayHost.SetTitle?.(`${prefix} ${mm}:${ss}`);
        this.trayHost.SetToolTip(`MemberJunction Notetaker (${this.status}): ${this.title ?? 'Recording'} — ${mm}:${ss}`);
    }

    private emitState(): void {
        this.onStateChanged?.(this.GetState());
    }
}
