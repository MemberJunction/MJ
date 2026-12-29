import type { LiveKitRecordingStorageStatus } from '@memberjunction/graphql-dataprovider';
import type { RecordingPolicyMode } from './recording-policy.service';

/**
 * Where the in-room recording control stands for the local user:
 * - `Hidden`: the user may not record here (not a host / co-host, the preview room, or the host turned recording off
 *   for the component) — nothing renders.
 * - `Prohibited`: the meeting's `RecordingPolicy` is `Off` — moderators see why there is no record button.
 * - `Unavailable`: policy allows recording but the server's recording storage is not configured (or cannot take
 *   LiveKit egress) — moderators see the reason instead of a silently missing button.
 * - `Available`: moderators can start a recording from the dock.
 * - `Recording` / `Paused`: a recording is in progress or paused between segments.
 */
export type MeetRecordingAvailabilityState = 'Hidden' | 'Prohibited' | 'Unavailable' | 'Available' | 'Recording' | 'Paused';

/** What {@link ResolveMeetRecordingAvailability} decides from. */
export interface MeetRecordingAvailabilityInput {
  /** The component-level master switch (`EnableRecording`). */
  EnableRecording: boolean;
  /** Whether the room is the server-less preview room (never records). */
  IsPreview: boolean;
  /** The meeting's `RecordingPolicy` (`Off` | `Allowed` | `Automatic`); unknown values read as `Allowed`. */
  Policy: RecordingPolicyMode | string | null | undefined;
  /** Whether the local user is the host or a co-host (recording is a moderator action). */
  CanModerate: boolean;
  /** The server's recording-storage readiness, or `null` while it has not answered yet (treated as ready). */
  StorageStatus: LiveKitRecordingStorageStatus | null;
  /** Whether a recording is in progress. */
  IsRecording: boolean;
  /** Whether a recording is paused between segments. */
  IsPaused: boolean;
}

/** The resolved recording availability: what renders, and why when recording can't start. */
export interface MeetRecordingAvailability {
  State: MeetRecordingAvailabilityState;
  /** Whether the dock's record button shows (only when a recording can actually start or stop). */
  ShowDockControl: boolean;
  /** Whether the More menu's Recording section shows (every state but `Hidden`). */
  ShowSection: boolean;
  /** One plain sentence for the More menu's Recording section. */
  Message: string;
}

/** The message shown when recording storage is not configured and the server gave no warning of its own. */
export const MEET_RECORDING_STORAGE_UNCONFIGURED_MESSAGE =
  'Recording is unavailable: cloud recording storage is not configured on this server. Ask an administrator to set MJ_MEETING_RECORDING_STORAGE_PROVIDER.';

/** Whether the server's recording storage can take a LiveKit recording (`null` = not checked yet, assumed ready). */
export function IsMeetRecordingStorageReady(status: LiveKitRecordingStorageStatus | null): boolean {
  return !status || (status.Configured && status.SupportedForLiveKitEgress !== false);
}

/**
 * Resolves whether the local user sees a recording control and, when they cannot record, why. Pure: the room component
 * calls it from a getter and tests drive it directly.
 */
export function ResolveMeetRecordingAvailability(input: MeetRecordingAvailabilityInput): MeetRecordingAvailability {
  if (!input.EnableRecording || input.IsPreview || !input.CanModerate) {
    return { State: 'Hidden', ShowDockControl: false, ShowSection: false, Message: '' };
  }
  if (input.IsRecording) {
    return { State: 'Recording', ShowDockControl: true, ShowSection: true, Message: 'Recording in progress. Everyone in the room was notified.' };
  }
  if (input.IsPaused) {
    return { State: 'Paused', ShowDockControl: true, ShowSection: true, Message: 'Recording paused. Resume to record the next segment.' };
  }
  if (input.Policy === 'Off') {
    return { State: 'Prohibited', ShowDockControl: false, ShowSection: true, Message: 'Recording is turned off for this meeting.' };
  }
  if (!IsMeetRecordingStorageReady(input.StorageStatus)) {
    const warning = input.StorageStatus?.WarningMessage?.trim();
    return {
      State: 'Unavailable',
      ShowDockControl: false,
      ShowSection: true,
      Message: warning ? `Recording is unavailable: ${warning}` : MEET_RECORDING_STORAGE_UNCONFIGURED_MESSAGE,
    };
  }
  const message =
    input.Policy === 'Automatic'
      ? 'This meeting records automatically. Participants are asked for consent.'
      : 'You can record this meeting. Participants are asked for consent when recording starts.';
  return { State: 'Available', ShowDockControl: true, ShowSection: true, Message: message };
}
