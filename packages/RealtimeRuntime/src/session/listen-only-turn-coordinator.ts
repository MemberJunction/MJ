/**
 * @fileoverview Coordinates when a `'listen-only'` realtime session triggers model turns so the
 * agent acts on call context (e.g. surfacing live-call cards or answering via text) without
 * interrupting human participants with spoken audio.
 *
 * Supports three explicit turn cadences (`ListenOnlyTurnCadence`):
 * - `'vad-silent'` — the provider's own VAD fires silent turns; the coordinator stays passive.
 * - `'transcript-cadence'` — accumulates final transcript characters and triggers a silent turn
 *   after a short quiet debounce once enough new transcript has arrived (or on a periodic ceiling
 *   during uninterrupted monologues, or after a speaker switch once minimum characters are met).
 * - `'manual'` — only triggers when the host explicitly calls {@link ListenOnlyTurnCoordinator.TriggerNow}.
 *
 * Framework-free and DOM-free: importable in plain Node tests.
 *
 * @module @memberjunction/realtime-runtime
 */

import type { ListenOnlyTurnCadence, RealtimeListenOnlyOptions } from '@memberjunction/ai';
import type { NotetakerSpeakerRole } from './notetaker-audio-tap';

/** Default periodic cadence ceiling (15 s) so continuous speech still triggers periodic silent evaluations. */
export const DEFAULT_LISTEN_ONLY_TRIGGER_INTERVAL_MS = 15_000;

/** Default minimum new final transcript characters (80 chars ~1–2 sentences) before triggering a silent turn. */
export const DEFAULT_LISTEN_ONLY_MIN_TRANSCRIPT_CHARS = 80;

/** Default quiet debounce window (1.5 s) after a final transcript or speaker switch before triggering. */
export const DEFAULT_LISTEN_ONLY_DEBOUNCE_QUIET_MS = 1_500;

/** Configuration for {@link ListenOnlyTurnCoordinator}. */
export interface ListenOnlyTurnCoordinatorOptions {
    /** Turn triggering strategy for the listen-only session. Defaults to `'transcript-cadence'`. */
    Cadence?: ListenOnlyTurnCadence;
    /** Maximum interval in milliseconds between cadence checks while new transcript is pending. */
    TriggerIntervalMs?: number;
    /** Minimum accumulated final transcript characters required before an automatic trigger fires. */
    MinNewTranscriptChars?: number;
    /** Quiet debounce delay in milliseconds after a final transcript before triggering. */
    DebounceQuietMs?: number;
    /** Callback invoked when the coordinator triggers a silent model turn. */
    OnTrigger: (reason: ListenOnlyTurnTriggerReason) => void | Promise<void>;
    /** Optional guard returning `true` when the realtime client already has a turn in flight. */
    IsTurnInFlight?: () => boolean;
}

/** Why a listen-only turn was triggered (useful for telemetry and tests). */
export type ListenOnlyTurnTriggerReason = 'quiet-debounce' | 'speaker-switch' | 'interval-ceiling' | 'manual';

/**
 * Coordinates silent turn triggers for `'listen-only'` realtime sessions.
 */
export class ListenOnlyTurnCoordinator {
    private readonly cadence: ListenOnlyTurnCadence;
    private readonly triggerIntervalMs: number;
    private readonly minNewTranscriptChars: number;
    private readonly debounceQuietMs: number;
    private readonly onTrigger: (reason: ListenOnlyTurnTriggerReason) => void | Promise<void>;
    private readonly isTurnInFlight: () => boolean;

    private pendingChars = 0;
    private lastSpeakerRole: NotetakerSpeakerRole | null = null;
    private paused = false;
    private disposed = false;
    private debounceTimer: ReturnType<typeof setTimeout> | null = null;
    private ceilingTimer: ReturnType<typeof setTimeout> | null = null;

    constructor(options: ListenOnlyTurnCoordinatorOptions) {
        this.cadence = options.Cadence ?? 'transcript-cadence';
        this.triggerIntervalMs = Math.max(
            250, // lower bound of 250 ms prevents tight timer loops under misconfiguration
            options.TriggerIntervalMs ?? DEFAULT_LISTEN_ONLY_TRIGGER_INTERVAL_MS,
        );
        this.minNewTranscriptChars = Math.max(
            1, // at least one non-empty character is needed before an automatic turn fires
            options.MinNewTranscriptChars ?? DEFAULT_LISTEN_ONLY_MIN_TRANSCRIPT_CHARS,
        );
        this.debounceQuietMs = Math.max(
            50, // minimum 50 ms quiet window avoids firing inside a burst of back-to-back segments
            options.DebounceQuietMs ?? DEFAULT_LISTEN_ONLY_DEBOUNCE_QUIET_MS,
        );
        this.onTrigger = options.OnTrigger;
        this.isTurnInFlight = options.IsTurnInFlight ?? (() => false);
    }

    /** Convenience builder translating {@link RealtimeListenOnlyOptions} into coordinator options. */
    public static FromListenOnlyOptions(
        listenOnly: RealtimeListenOnlyOptions | null | undefined,
        onTrigger: (reason: ListenOnlyTurnTriggerReason) => void | Promise<void>,
        isTurnInFlight?: () => boolean,
    ): ListenOnlyTurnCoordinator {
        return new ListenOnlyTurnCoordinator({
            Cadence: listenOnly?.TurnCadence ?? 'transcript-cadence',
            DebounceQuietMs: listenOnly?.CadenceDebounceMs,
            MinNewTranscriptChars: listenOnly?.MinNewTranscriptChars,
            OnTrigger: onTrigger,
            IsTurnInFlight: isTurnInFlight,
        });
    }

    /** Active turn-triggering cadence mode. */
    public get Cadence(): ListenOnlyTurnCadence {
        return this.cadence;
    }

    /** Accumulated final transcript characters waiting for the next silent turn. */
    public get PendingChars(): number {
        return this.pendingChars;
    }

    /** Whether automatic and manual triggers are temporarily paused. */
    public get IsPaused(): boolean {
        return this.paused;
    }

    /** Whether {@link Dispose} has been called. */
    public get IsDisposed(): boolean {
        return this.disposed;
    }

    /**
     * Records a completed transcript utterance from the call audio stream.
     * In `'transcript-cadence'` mode, arms the quiet debounce and periodic ceiling timers once
     * the accumulated character count reaches `MinNewTranscriptChars`.
     */
    public OnTranscriptFinal(text: string, speakerRole?: NotetakerSpeakerRole): void {
        if (this.disposed) {
            return;
        }
        const trimmed = text.trim();
        if (trimmed.length === 0) {
            return;
        }
        const speakerChanged =
            speakerRole !== undefined &&
            this.lastSpeakerRole !== null &&
            speakerRole !== this.lastSpeakerRole;
        if (speakerRole !== undefined) {
            this.lastSpeakerRole = speakerRole;
        }
        this.pendingChars += trimmed.length;

        if (this.cadence !== 'transcript-cadence' || this.paused) {
            return;
        }
        if (this.pendingChars < this.minNewTranscriptChars) {
            return;
        }
        this.armDebounceTimer(speakerChanged ? 'speaker-switch' : 'quiet-debounce');
        this.armCeilingTimer();
    }

    /**
     * Notifies the coordinator that the active speaker changed (from external audio tap telemetry).
     * In `'transcript-cadence'` mode, schedules a quick quiet-debounce trigger if enough transcript
     * has accumulated.
     */
    public OnSpeakerSwitch(speakerRole: NotetakerSpeakerRole): void {
        if (this.disposed) {
            return;
        }
        const changed = this.lastSpeakerRole !== null && this.lastSpeakerRole !== speakerRole;
        this.lastSpeakerRole = speakerRole;
        if (!changed || this.cadence !== 'transcript-cadence' || this.paused) {
            return;
        }
        if (this.pendingChars >= this.minNewTranscriptChars) {
            this.armDebounceTimer('speaker-switch');
        }
    }

    /**
     * Explicitly triggers a silent model turn right now (the primary trigger in `'manual'` mode,
     * and also available as an on-demand override in `'transcript-cadence'` mode).
     *
     * @returns `true` if a trigger was fired, `false` when paused, disposed, or a turn is already in flight.
     */
    public TriggerNow(): boolean {
        return this.fireTrigger('manual');
    }

    /** Temporarily suspends triggers and clears any pending timers without discarding `PendingChars`. */
    public Pause(): void {
        this.paused = true;
        this.clearTimers();
    }

    /** Resumes triggers; in `'transcript-cadence'` mode, re-arms debounce if pending chars meet the threshold. */
    public Resume(): void {
        if (this.disposed || !this.paused) {
            return;
        }
        this.paused = false;
        if (this.cadence === 'transcript-cadence' && this.pendingChars >= this.minNewTranscriptChars) {
            this.armDebounceTimer('quiet-debounce');
            this.armCeilingTimer();
        }
    }

    /** Permanently stops the coordinator and cancels all timers. */
    public Dispose(): void {
        this.disposed = true;
        this.clearTimers();
        this.pendingChars = 0;
    }

    private armDebounceTimer(reason: ListenOnlyTurnTriggerReason): void {
        if (this.debounceTimer) {
            clearTimeout(this.debounceTimer);
        }
        this.debounceTimer = setTimeout(() => {
            this.debounceTimer = null;
            this.fireTrigger(reason);
        }, this.debounceQuietMs);
    }

    private armCeilingTimer(): void {
        if (this.ceilingTimer) {
            return;
        }
        this.ceilingTimer = setTimeout(() => {
            this.ceilingTimer = null;
            this.fireTrigger('interval-ceiling');
        }, this.triggerIntervalMs);
    }

    private fireTrigger(reason: ListenOnlyTurnTriggerReason): boolean {
        if (this.disposed || this.paused) {
            return false;
        }
        if (this.isTurnInFlight()) {
            // Re-arm quiet debounce if in transcript-cadence so accumulated text is not dropped
            if (this.cadence === 'transcript-cadence' && this.pendingChars >= this.minNewTranscriptChars) {
                this.armDebounceTimer(reason === 'manual' ? 'quiet-debounce' : reason);
            }
            return false;
        }
        this.clearTimers();
        this.pendingChars = 0;
        void this.onTrigger(reason);
        return true;
    }

    private clearTimers(): void {
        if (this.debounceTimer) {
            clearTimeout(this.debounceTimer);
            this.debounceTimer = null;
        }
        if (this.ceilingTimer) {
            clearTimeout(this.ceilingTimer);
            this.ceilingTimer = null;
        }
    }
}
