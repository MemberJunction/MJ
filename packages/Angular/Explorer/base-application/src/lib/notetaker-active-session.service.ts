import { Injectable } from '@angular/core';
import { BehaviorSubject, Observable } from 'rxjs';

/** Snapshot of an actively running Notetaker Studio browser recording session. */
export interface NotetakerActiveRecordingSnapshot {
    /** True while Notetaker Studio is actively recording audio in the browser. */
    IsRecording: boolean;
    /** Active `MJ: Notetaker Sessions.ID`, or `null` when idle. */
    SessionID: string | null;
    /** Active meeting title shown in tooltips / accessibility labels, or `null` when idle. */
    Title: string | null;
    /** Epoch ms when the active recording began (drives the live `MM:SS` counter), or `null` when idle. */
    StartedAtMs: number | null;
}

const IDLE_RECORDING_SNAPSHOT: Readonly<NotetakerActiveRecordingSnapshot> = Object.freeze({
    IsRecording: false,
    SessionID: null,
    Title: null,
    StartedAtMs: null,
});

/** Formats elapsed recording duration (`MM:SS` or `HH:MM:SS`) from a start epoch timestamp. */
export function FormatNotetakerRecordingElapsed(
    startedAtMs: number | null,
    nowMs: number = Date.now(),
): string {
    if (startedAtMs == null || !Number.isFinite(startedAtMs)) {
        return '00:00';
    }
    const elapsedSec = Math.max(0, Math.floor((nowMs - startedAtMs) / 1000));
    const hours = Math.floor(elapsedSec / 3600);
    const minutes = Math.floor((elapsedSec % 3600) / 60);
    const seconds = elapsedSec % 60;
    const mm = String(minutes).padStart(2, '0');
    const ss = String(seconds).padStart(2, '0');
    if (hours > 0) {
        return `${String(hours).padStart(2, '0')}:${mm}:${ss}`;
    }
    return `${mm}:${ss}`;
}

/**
 * Lightweight global signal shared between L3 `NotetakerStudioResourceComponent` and MJ Explorer's
 * global header (`ShellComponent` / `NotetakerRecordingPillComponent`).
 *
 * Keeps L2 `@memberjunction/ng-conversations` strictly Explorer-free: `<mj-notetaker-studio>`
 * emits `(RecordingStateChanged)` upward to its L3 wrapper, which updates this root service so
 * Explorer can display a persistent pulsing recording indicator whenever the user navigates to
 * another tab or application while Notetaker is still live.
 */
@Injectable({ providedIn: 'root' })
export class NotetakerActiveSessionService {
    private readonly stateSubject = new BehaviorSubject<NotetakerActiveRecordingSnapshot>({
        ...IDLE_RECORDING_SNAPSHOT,
    });

    /** Stream of active Notetaker recording snapshots (replays current state on subscribe). */
    public readonly State$: Observable<NotetakerActiveRecordingSnapshot> = this.stateSubject.asObservable();

    /** Synchronous current active-recording snapshot. */
    public get Current(): NotetakerActiveRecordingSnapshot {
        return this.stateSubject.value;
    }

    /** Updates the global active-recording state. */
    public SetRecording(snapshot: NotetakerActiveRecordingSnapshot): void {
        if (!snapshot.IsRecording) {
            this.ClearRecording();
            return;
        }
        this.stateSubject.next({
            IsRecording: true,
            SessionID: snapshot.SessionID ?? null,
            Title: snapshot.Title ?? null,
            StartedAtMs: snapshot.StartedAtMs ?? Date.now(),
        });
    }

    /** Resets the global active-recording state to idle. */
    public ClearRecording(): void {
        if (!this.stateSubject.value.IsRecording) {
            return;
        }
        this.stateSubject.next({ ...IDLE_RECORDING_SNAPSHOT });
    }
}
