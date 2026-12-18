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
  /**
   * The workspace tab id hosting the live room, when known. The PiP's Return activates exactly this tab, so a second
   * Meet tab (e.g. Library) is never mistaken for the call's host.
   */
  SourceTabId?: string | null;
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
  /** The AI agent's live status line (e.g. `Sage is taking notes`), shown in the compact PiP when set. */
  AiAgentStatus?: string | null;
  /** What the call's stage shows: participants' video, or the whiteboard. */
  StageMode?: 'video' | 'whiteboard';
}

/** Control callbacks registered by the component hosting the live LiveKit room. */
export interface MeetActiveSessionCallbacks {
  /** Toggles the local microphone mute state. */
  ToggleMicrophone?: () => void | Promise<void>;
  /** Toggles the local camera state. */
  ToggleCamera?: () => void | Promise<void>;
  /** Disconnects cleanly from the LiveKit room. */
  LeaveCall?: () => void | Promise<void>;
  /** Brings the minimized call back on screen (the PiP's Return), once the shell has switched to the call's tab. */
  RestoreCall?: () => void | Promise<void>;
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

/** Registration input: everything except the fields the service fills in itself. */
export type MeetActiveSessionRegistration = Omit<MeetActiveSessionSnapshot, 'StartedAt' | 'DocumentPipOpen'> &
  Partial<Pick<MeetActiveSessionSnapshot, 'StartedAt' | 'DocumentPipOpen'>>;

/** Monotonic suffix keeping owner tokens unique even when `crypto.randomUUID` is unavailable. */
let meetOwnerTokenSeq = 0;

/**
 * Mints a unique owner token for one call-hosting component instance. The token proves ownership of the global Meet
 * session: only the holder may update, unregister, or toggle immersive mode for the call it registered.
 */
export function CreateMeetSessionOwnerToken(prefix = 'meet-owner'): string {
  meetOwnerTokenSeq += 1;
  const random =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return `${prefix}-${meetOwnerTokenSeq}-${random}`;
}

/**
 * Explorer-level singleton tracking the active MJ Meet LiveKit session so calls survive tab and
 * app navigation, power the global `<mj-meet-floating-pip>` overlay, and support Document PiP popout.
 *
 * **Single-call ownership.** Exactly one component instance owns the active call at a time, identified by the opaque
 * `ownerToken` it registered with. A second owner's {@link RegisterSession} is refused while the first call is active,
 * and {@link UpdateSession} / {@link SetImmersive} / {@link UnregisterSession} are strict no-ops for anyone but the
 * owner — so one resource can never overwrite another call's PiP identity, media state or controls. Only
 * {@link ForceClearSession} (global sign-out / shell teardown) clears a session without the owner's token.
 */
@Injectable({ providedIn: 'root' })
export class MeetActiveSessionService {
  private readonly state$ = new BehaviorSubject<MeetActiveSessionSnapshot | null>(null);
  private readonly immersiveModeActive$ = new BehaviorSubject<boolean>(false);
  private callbacks: MeetActiveSessionCallbacks = {};
  private ownerToken: string | null = null;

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

  /**
   * Whether the live call is on screen in immersive mode: the Explorer shell collapses its header and tab strip and
   * suppresses the floating chat FAB while it is `true`. Only the call's owner sets it (see {@link SetImmersive}); it
   * clears automatically when the session is unregistered.
   */
  public readonly ImmersiveModeActive$: Observable<boolean> = this.immersiveModeActive$.asObservable();

  /** Current immersive-mode flag (see {@link ImmersiveModeActive$}). */
  public get ImmersiveModeActive(): boolean {
    return this.immersiveModeActive$.value;
  }

  /** True when an MJ Meet session is currently active. */
  public get HasActiveCall(): boolean {
    return this.state$.value !== null;
  }

  /** True when an MJ Meet session is currently active (method form of {@link HasActiveCall}). */
  public HasActiveSession(): boolean {
    return this.state$.value !== null;
  }

  /** Whether `ownerToken` owns the active session. */
  public IsSessionOwner(ownerToken: string | null | undefined): boolean {
    return !!ownerToken && this.state$.value !== null && this.ownerToken === ownerToken;
  }

  /**
   * Registers the active Meet session and its control callbacks. Returns `false` (and changes nothing) when a session
   * owned by a DIFFERENT `ownerToken` is already active; the same owner may re-register (e.g. after reconnecting).
   */
  public RegisterSession(
    snapshot: MeetActiveSessionRegistration,
    ownerToken: string,
    callbacks: MeetActiveSessionCallbacks = {}
  ): boolean {
    if (!ownerToken) {
      return false;
    }
    if (this.state$.value !== null && this.ownerToken !== ownerToken) {
      return false;
    }
    this.ownerToken = ownerToken;
    this.callbacks = callbacks;
    this.state$.next({
      ...snapshot,
      StartedAt: snapshot.StartedAt ?? Date.now(),
      DocumentPipOpen: snapshot.DocumentPipOpen ?? false,
    });
    return true;
  }

  /** Patches the active session snapshot. A no-op (returns `false`) unless `ownerToken` owns the session. */
  public UpdateSession(patch: Partial<MeetActiveSessionSnapshot>, ownerToken: string): boolean {
    if (!this.IsSessionOwner(ownerToken)) {
      return false;
    }
    this.patchState(patch);
    return true;
  }

  /** Enters or leaves immersive mode for the owner's call. A no-op (returns `false`) for anyone but the owner. */
  public SetImmersive(immersive: boolean, ownerToken: string): boolean {
    if (!this.IsSessionOwner(ownerToken)) {
      return false;
    }
    this.setImmersiveFlag(immersive);
    return true;
  }

  /**
   * Updates whether the shell's Document PiP window is open. This is shell-owned presentation state (the PiP window
   * belongs to the shell, not to the call host), so it needs no owner token.
   */
  public SetDocumentPipOpen(open: boolean): void {
    this.patchState({ DocumentPipOpen: open });
  }

  /** Clears the active session. A no-op (returns `false`) unless `ownerToken` owns it. */
  public UnregisterSession(ownerToken: string): boolean {
    if (!this.IsSessionOwner(ownerToken)) {
      return false;
    }
    this.clearState();
    return true;
  }

  /**
   * Clears the active session regardless of owner. Reserved for global sign-out and shell teardown, where the owning
   * component is going away with everything else.
   */
  public ForceClearSession(): void {
    this.clearState();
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

  /** Asks the active call host to bring the call back on screen (after the shell focused the call's tab). */
  public async ReturnToCall(): Promise<void> {
    if (!this.state$.value || !this.callbacks.RestoreCall) {
      return;
    }
    await this.callbacks.RestoreCall();
  }

  /** Invokes the active call host's leave callback, then clears the session that was active when Leave was pressed. */
  public async LeaveCall(): Promise<void> {
    const owner = this.ownerToken;
    if (!this.state$.value || !owner) {
      this.setImmersiveFlag(false);
      return;
    }
    this.setImmersiveFlag(false);
    const leave = this.callbacks.LeaveCall;
    try {
      if (leave) {
        await leave();
      }
    } finally {
      this.UnregisterSession(owner);
    }
  }

  private patchState(patch: Partial<MeetActiveSessionSnapshot>): void {
    const current = this.state$.value;
    if (current) {
      this.state$.next({ ...current, ...patch });
    }
  }

  private setImmersiveFlag(active: boolean): void {
    if (this.immersiveModeActive$.value !== active) {
      this.immersiveModeActive$.next(active);
    }
  }

  private clearState(): void {
    this.callbacks = {};
    this.ownerToken = null;
    this.setImmersiveFlag(false);
    if (this.state$.value !== null) {
      this.state$.next(null);
    }
  }
}
