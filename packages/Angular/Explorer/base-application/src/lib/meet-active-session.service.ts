import { Injectable } from '@angular/core';
import { BehaviorSubject, type Observable } from 'rxjs';
import { GetGlobalObjectStore } from '@memberjunction/global';

/** Global object store key holding the active Explorer `MeetActiveSessionService` singleton. */
export const MEET_ACTIVE_SESSION_STORE_KEY = '___SINGLETON__MeetActiveSessionService';

/** Snapshot of an in-progress MJ Meet call shared across Explorer shell navigation. */
export interface MeetActiveSessionSnapshot {
  /** Stable session identifier (meeting ID or room name). */
  SessionId: string;
  /** Active LiveKit room name. */
  RoomName: string;
  /** Optional database `MJ: Meetings.ID`. */
  MeetingId: string | null;
  /** Human-readable meeting/room title displayed in the Floating PiP. */
  Title: string;
  /** Resource driver class that owns the live component instance (e.g. `'MeetingsResource'`). */
  SourceDriverClass: string;
  /** Optional nav item name within the Meet app to activate on Return. */
  SourceNavItemName?: string;
  /** Epoch ms timestamp when the call connected. */
  StartedAt: number;
  /** Whether the local microphone is currently unmuted. */
  MicrophoneEnabled: boolean;
  /** Whether the local camera is currently enabled. */
  CameraEnabled: boolean;
  /** Whether local screen sharing is active. */
  ScreenShareEnabled: boolean;
  /** Display name of the current active speaker, if any. */
  ActiveSpeakerName: string | null;
  /** Total participant count in the room (local + remote). */
  ParticipantCount: number;
  /** Optional live video `MediaStream` mirrored into the Floating PiP preview. */
  PreviewVideoStream: MediaStream | null;
  /** True when the browser Document Picture-in-Picture window is currently open. */
  DocumentPipOpen: boolean;
}

/** Control callbacks registered by the component hosting the live LiveKit room. */
export interface MeetActiveSessionCallbacks {
  /** Toggles the local microphone mute state. */
  ToggleMicrophone?: () => void | Promise<void>;
  /** Toggles the local camera state. */
  ToggleCamera?: () => void | Promise<void>;
  /** Disconnects cleanly from the LiveKit room. */
  LeaveCall?: () => void | Promise<void>;
}

/** Formats an elapsed duration in whole seconds as `MM:SS` or `H:MM:SS`. */
export function FormatMeetCallElapsed(elapsedSeconds: number): string {
  const clamped = Math.max(0, Math.floor(Number.isFinite(elapsedSeconds) ? elapsedSeconds : 0));
  const hours = Math.floor(clamped / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  const seconds = clamped % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

/**
 * Explorer-level singleton tracking the active MJ Meet LiveKit session so calls survive tab and
 * app navigation, power the global `<mj-meet-floating-pip>` overlay, and support Document PiP popout.
 */
@Injectable({ providedIn: 'root' })
export class MeetActiveSessionService {
  private readonly state$ = new BehaviorSubject<MeetActiveSessionSnapshot | null>(null);
  private callbacks: MeetActiveSessionCallbacks = {};

  constructor() {
    const store = GetGlobalObjectStore();
    if (store) {
      store[MEET_ACTIVE_SESSION_STORE_KEY] = this;
    }
  }

  /** Observable stream emitting the current active Meet call snapshot or `null` when idle. */
  public readonly State$: Observable<MeetActiveSessionSnapshot | null> = this.state$.asObservable();

  /** Current active Meet call snapshot, or `null` when no call is active. */
  public get Current(): MeetActiveSessionSnapshot | null {
    return this.state$.value;
  }

  /** True when an MJ Meet session is currently active. */
  public get HasActiveCall(): boolean {
    return this.state$.value !== null;
  }

  /** Registers an active Meet session and control callbacks for shell-wide persistence. */
  public StartSession(
    snapshot: Omit<MeetActiveSessionSnapshot, 'StartedAt' | 'DocumentPipOpen'> &
      Partial<Pick<MeetActiveSessionSnapshot, 'StartedAt' | 'DocumentPipOpen'>>,
    callbacks: MeetActiveSessionCallbacks = {}
  ): void {
    this.callbacks = callbacks;
    this.state$.next({
      ...snapshot,
      StartedAt: snapshot.StartedAt ?? Date.now(),
      DocumentPipOpen: snapshot.DocumentPipOpen ?? false,
    });
  }

  /** Updates fields on the active session snapshot when one is active. */
  public UpdateSession(patch: Partial<MeetActiveSessionSnapshot>): void {
    const current = this.state$.value;
    if (!current) {
      return;
    }
    this.state$.next({ ...current, ...patch });
  }

  /** Updates whether a Document PiP window is open for the current call. */
  public SetDocumentPipOpen(open: boolean): void {
    this.UpdateSession({ DocumentPipOpen: open });
  }

  /**
   * Clears the active Meet session. When `sessionId` is supplied, clears only if it matches the
   * currently active session (preventing stale component teardown from clearing a newer call).
   */
  public ClearSession(sessionId?: string): void {
    const current = this.state$.value;
    if (!current) {
      return;
    }
    if (sessionId && current.SessionId !== sessionId) {
      return;
    }
    this.callbacks = {};
    this.state$.next(null);
  }

  /** Invokes the active call host's microphone toggle callback. */
  public async ToggleMicrophone(): Promise<void> {
    if (!this.state$.value || !this.callbacks.ToggleMicrophone) {
      return;
    }
    await this.callbacks.ToggleMicrophone();
  }

  /** Invokes the active call host's camera toggle callback. */
  public async ToggleCamera(): Promise<void> {
    if (!this.state$.value || !this.callbacks.ToggleCamera) {
      return;
    }
    await this.callbacks.ToggleCamera();
  }

  /** Invokes the active call host's leave callback and clears session state. */
  public async LeaveCall(): Promise<void> {
    const current = this.state$.value;
    if (!current) {
      return;
    }
    const leave = this.callbacks.LeaveCall;
    try {
      if (leave) {
        await leave();
      }
    } finally {
      this.ClearSession(current.SessionId);
    }
  }
}
