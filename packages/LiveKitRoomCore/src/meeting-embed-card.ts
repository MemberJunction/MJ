/**
 * Pure TypeScript view-model resolver for `<mj-meeting-card-widget>` and `<mj-meet-embed-card>`.
 * Computes lifecycle state (`Scheduled`, `StartingSoon`, `Live`, `Ended`, `RecordingReady`, `NotesReady`),
 * countdown copy, one-tap dial-in URI, honest artifact readiness, and CTA enablement with zero
 * Angular/MJ dependencies.
 *
 * Artifact honesty: `CanOpenReplay` / `Open Replay` are reserved for meetings with playable media
 * (`HasRecording` or a `RecordingUrl`). A meeting with only notes, a summary, a transcript, or a saved
 * whiteboard resolves to `NotesReady` with a `View Recap` action instead.
 */

import { FormatDialInDisplay, FormatDialInTelUri } from './meeting-dial-in';
import {
  FormatMeetingJoinUrl,
  type MeetingScheduleAccessPolicy,
} from './meeting-schedule-draft';
import { FormatMeetingRange, ParseMeetingDate } from './meeting-timestamp-format';

/** Visual lifecycle state surfaced on an embedded meeting card. */
export type MeetingEmbedCardState =
  | 'Scheduled'
  | 'StartingSoon'
  | 'Live'
  | 'Ended'
  | 'RecordingReady'
  | 'NotesReady';

/**
 * What post-call artifacts a meeting honestly has:
 * - `video_recap`  — playable recording media exists.
 * - `notes_only`   — notes / summary / transcript / whiteboard exist, but no playable recording.
 * - `processing`   — the recording is still being processed (not yet playable).
 * - `no_recording` — nothing was captured.
 */
export type ArtifactBadgeKind = 'video_recap' | 'audio_recap' | 'notes_only' | 'no_recording' | 'processing';

/** What a meeting's playable recording carries: picture and sound, or sound only. */
export type MeetingRecordingMediaKind = 'video' | 'audio';

/** Semantic badge tone mapped by L1 widgets to `--mj-status-*` tokens. */
export type MeetingEmbedCardTone = 'info' | 'warning' | 'success' | 'neutral' | 'error';

/** Raw meeting input accepted by {@link ResolveMeetingEmbedCardViewModel}. */
export interface MeetingEmbedCardInput {
  MeetingID: string;
  Title: string;
  Status: 'Scheduled' | 'Live' | 'Ended' | 'Cancelled';
  ScheduledStartAt?: Date | string | null;
  ScheduledEndAt?: Date | string | null;
  StartedAt?: Date | string | null;
  EndedAt?: Date | string | null;
  HostName?: string | null;
  JoinCode?: string | null;
  JoinUrl?: string | null;
  BaseUrl?: string | null;
  AllowPhoneDialIn?: boolean;
  DialInPhoneNumber?: string | null;
  DialInCode?: string | null;
  AccessPolicy?: MeetingScheduleAccessPolicy | null;
  WaitingRoomEnabled?: boolean;
  HasPasscode?: boolean;
  IsRecording?: boolean;
  HasRecording?: boolean;
  RecordingUrl?: string | null;
  /** True while a recording exists but is still being processed (not yet playable). */
  RecordingProcessing?: boolean;
  /** What the playable recording carries (`audio` → `Audio + Recap`); omitted reads as `video`. */
  RecordingMediaKind?: MeetingRecordingMediaKind | null;
  TranscriptID?: string | null;
  /** Meeting notes were captured (agent or human). */
  HasNotes?: boolean;
  /** An executive summary exists. */
  HasSummary?: boolean;
  /** At least one whiteboard was saved for the meeting. */
  HasWhiteboard?: boolean;
  ParticipantCount?: number | null;
  TimeZone?: string | null;
  /** Minutes before `ScheduledStartAt` when a Scheduled meeting transitions to `StartingSoon` (default 15). */
  StartingSoonThresholdMinutes?: number;
}

/** Resolved view-model consumed by L1 `<mj-meeting-card-widget>`. */
export interface MeetingEmbedCardViewModel {
  MeetingID: string;
  Title: string;
  State: MeetingEmbedCardState;
  StatusBadgeLabel: string;
  StatusBadgeTone: MeetingEmbedCardTone;
  IsCancelled: boolean;
  HostName: string | null;
  ScheduleLabel: string;
  CountdownLabel: string | null;
  JoinCode: string | null;
  JoinUrl: string | null;
  DialInTelUri: string | null;
  DialInDisplay: string | null;
  ParticipantCount: number | null;
  CanJoin: boolean;
  PrimaryActionLabel: string;
  CanCopyGuestLink: boolean;
  CanDownloadIcs: boolean;
  /** True only when playable recording media exists — never for notes-only meetings. */
  CanOpenReplay: boolean;
  /** True when any post-call artifact (recording or notes/summary/transcript/whiteboard) can be opened. */
  CanOpenRecap: boolean;
  /** Honest artifact readiness for ended meetings; `null` while the meeting is upcoming or live. */
  ArtifactBadgeKind: ArtifactBadgeKind | null;
  /** Human label for {@link ArtifactBadgeKind} (`Video + Recap`, `Notes only`, `Processing`, `No recording`). */
  ArtifactBadgeLabel: string | null;
  HasRecording: boolean;
  HasNotes: boolean;
  HasSummary: boolean;
  HasWhiteboard: boolean;
  WaitingRoomEnabled: boolean;
  HasPasscode: boolean;
  IsRecording: boolean;
}

/** Default lead window (15 minutes) before start time to badge a meeting as StartingSoon. */
export const DEFAULT_STARTING_SOON_THRESHOLD_MINUTES = 15; // Standard pre-meeting join reminder window
/** Milliseconds in one minute for countdown calculation. */
const MS_PER_MINUTE = 60_000; // Standard 60 * 1000 ms/min conversion
/** Minutes in one hour for countdown formatting. */
const MINUTES_PER_HOUR = 60; // Standard 60 min/hr conversion

/**
 * Resolves a raw meeting summary into a deterministic {@link MeetingEmbedCardViewModel}
 * across all 5 card lifecycle states (`Scheduled`, `StartingSoon`, `Live`, `Ended`, `RecordingReady`).
 */
export function ResolveMeetingEmbedCardViewModel(
  input: MeetingEmbedCardInput,
  now: Date = new Date(),
): MeetingEmbedCardViewModel {
  const startDate = ParseMeetingDate(input.ScheduledStartAt ?? input.StartedAt);
  const endDate = ParseMeetingDate(input.ScheduledEndAt ?? input.EndedAt);
  const artifacts = ResolveMeetingArtifactReadiness(input);
  const thresholdMin = Math.max(
    1,
    Math.floor(input.StartingSoonThresholdMinutes ?? DEFAULT_STARTING_SOON_THRESHOLD_MINUTES),
  );
  const state = resolveCardState(input, artifacts, startDate, endDate, now, thresholdMin);
  const isCancelled = input.Status === 'Cancelled';
  const joinCode = input.JoinCode?.trim() || null;
  const joinUrl =
    input.JoinUrl?.trim() ||
    (joinCode ? FormatMeetingJoinUrl(joinCode, input.BaseUrl) : null);

  const dialInEnabled = input.AllowPhoneDialIn !== false && Boolean(input.DialInPhoneNumber?.trim());
  const dialInTelUri = dialInEnabled
    ? FormatDialInTelUri(input.DialInPhoneNumber, input.DialInCode)
    : null;
  const dialInDisplay = dialInEnabled
    ? FormatDialInDisplay(input.DialInPhoneNumber, input.DialInCode)
    : null;

  const badge = resolveBadgePresentation(state, isCancelled);
  const canJoin = state === 'Scheduled' || state === 'StartingSoon' || state === 'Live';
  const canOpenReplay = state === 'RecordingReady' && artifacts.HasRecording;
  const canOpenRecap = state === 'RecordingReady' || state === 'NotesReady';
  const artifactKind = isPostCallState(state, isCancelled) ? artifacts.Kind : null;
  const canDownloadIcs = !isCancelled && startDate !== null;
  const canCopyGuestLink = !isCancelled && joinUrl !== null;

  return {
    MeetingID: input.MeetingID,
    Title: input.Title.trim() || 'Untitled Meeting',
    State: state,
    StatusBadgeLabel: badge.label,
    StatusBadgeTone: badge.tone,
    IsCancelled: isCancelled,
    HostName: input.HostName?.trim() || null,
    ScheduleLabel: formatScheduleLabel(startDate, endDate, input.TimeZone, state),
    CountdownLabel: formatCountdownLabel(state, startDate, now),
    JoinCode: joinCode,
    JoinUrl: joinUrl,
    DialInTelUri: dialInTelUri,
    DialInDisplay: dialInDisplay,
    ParticipantCount: typeof input.ParticipantCount === 'number' ? input.ParticipantCount : null,
    CanJoin: canJoin,
    PrimaryActionLabel: resolvePrimaryActionLabel(state, isCancelled),
    CanCopyGuestLink: canCopyGuestLink,
    CanDownloadIcs: canDownloadIcs,
    CanOpenReplay: canOpenReplay,
    CanOpenRecap: canOpenRecap,
    ArtifactBadgeKind: artifactKind,
    ArtifactBadgeLabel: artifactKind ? ARTIFACT_BADGE_LABELS[artifactKind] : null,
    HasRecording: artifacts.HasRecording,
    HasNotes: artifacts.HasNotes,
    HasSummary: artifacts.HasSummary,
    HasWhiteboard: artifacts.HasWhiteboard,
    WaitingRoomEnabled: Boolean(input.WaitingRoomEnabled),
    HasPasscode: Boolean(input.HasPasscode),
    IsRecording: Boolean(input.IsRecording),
  };
}

/** Honest artifact readiness derived from a meeting's raw artifact flags. */
export interface MeetingArtifactReadiness {
  Kind: ArtifactBadgeKind;
  HasRecording: boolean;
  HasNotes: boolean;
  HasSummary: boolean;
  HasWhiteboard: boolean;
  HasTranscript: boolean;
}

/** Human labels for each {@link ArtifactBadgeKind}. */
export const ARTIFACT_BADGE_LABELS: Readonly<Record<ArtifactBadgeKind, string>> = {
  video_recap: 'Video + Recap',
  audio_recap: 'Audio + Recap',
  notes_only: 'Notes only',
  processing: 'Processing',
  no_recording: 'No recording',
};

/**
 * Classifies a meeting's post-call artifacts. Playable recording media wins (`video_recap`, or `audio_recap` for a
 * sound-only recording); a recording still being processed reports `processing`; any notes / summary / transcript /
 * whiteboard without media reports `notes_only`; otherwise `no_recording`.
 */
export function ResolveMeetingArtifactReadiness(input: {
  HasRecording?: boolean;
  RecordingUrl?: string | null;
  RecordingProcessing?: boolean;
  RecordingMediaKind?: MeetingRecordingMediaKind | null;
  TranscriptID?: string | null;
  HasNotes?: boolean;
  HasSummary?: boolean;
  HasWhiteboard?: boolean;
}): MeetingArtifactReadiness {
  const hasRecording = Boolean(input.HasRecording || input.RecordingUrl?.trim());
  const hasTranscript = Boolean(input.TranscriptID?.trim());
  const hasSummary = Boolean(input.HasSummary);
  const hasWhiteboard = Boolean(input.HasWhiteboard);
  const hasNotes = Boolean(input.HasNotes) || hasSummary || hasTranscript;
  return {
    Kind: resolveArtifactKind(hasRecording, Boolean(input.RecordingProcessing), hasNotes || hasWhiteboard, input.RecordingMediaKind ?? 'video'),
    HasRecording: hasRecording,
    HasNotes: hasNotes,
    HasSummary: hasSummary,
    HasWhiteboard: hasWhiteboard,
    HasTranscript: hasTranscript,
  };
}

function resolveArtifactKind(hasRecording: boolean, processing: boolean, hasNotes: boolean, media: MeetingRecordingMediaKind): ArtifactBadgeKind {
  if (hasRecording && !processing) {
    return media === 'audio' ? 'audio_recap' : 'video_recap';
  }
  if (processing) {
    return 'processing';
  }
  return hasNotes ? 'notes_only' : 'no_recording';
}

function isPostCallState(state: MeetingEmbedCardState, isCancelled: boolean): boolean {
  return !isCancelled && (state === 'Ended' || state === 'RecordingReady' || state === 'NotesReady');
}

function resolveEndedState(artifacts: MeetingArtifactReadiness): MeetingEmbedCardState {
  switch (artifacts.Kind) {
    case 'video_recap':
    case 'audio_recap':
      return 'RecordingReady';
    case 'notes_only':
      return 'NotesReady';
    default:
      return 'Ended';
  }
}

function resolveCardState(
  input: MeetingEmbedCardInput,
  artifacts: MeetingArtifactReadiness,
  startDate: Date | null,
  endDate: Date | null,
  now: Date,
  thresholdMinutes: number,
): MeetingEmbedCardState {
  if (input.Status === 'Live') {
    return 'Live';
  }
  if (input.Status === 'Ended') {
    return resolveEndedState(artifacts);
  }
  if (input.Status === 'Cancelled') {
    return 'Ended';
  }

  // Scheduled — treat past-end unstarted meetings as Ended (or RecordingReady / NotesReady when artifacts exist)
  if (endDate && now.getTime() > endDate.getTime()) {
    return resolveEndedState(artifacts);
  }
  if (startDate) {
    const minutesUntilStart = (startDate.getTime() - now.getTime()) / MS_PER_MINUTE;
    const isBeforeEnd = !endDate || now.getTime() <= endDate.getTime();
    if (minutesUntilStart <= thresholdMinutes && isBeforeEnd) {
      return 'StartingSoon';
    }
  }
  return 'Scheduled';
}

function resolveBadgePresentation(
  state: MeetingEmbedCardState,
  isCancelled: boolean,
): { label: string; tone: MeetingEmbedCardTone } {
  switch (state) {
    case 'Live':
      return { label: 'Live Now', tone: 'success' };
    case 'StartingSoon':
      return { label: 'Starting Soon', tone: 'warning' };
    case 'RecordingReady':
      return { label: 'Recording Ready', tone: 'info' };
    case 'NotesReady':
      return { label: 'Notes Ready', tone: 'info' };
    case 'Ended':
      return isCancelled
        ? { label: 'Cancelled', tone: 'error' }
        : { label: 'Ended', tone: 'neutral' };
    case 'Scheduled':
    default:
      return { label: 'Scheduled', tone: 'info' };
  }
}

function resolvePrimaryActionLabel(state: MeetingEmbedCardState, isCancelled: boolean): string {
  switch (state) {
    case 'Live':
      return 'Join Live';
    case 'StartingSoon':
      return 'Join Now';
    case 'RecordingReady':
      return 'Open Replay';
    case 'NotesReady':
      return 'View Recap';
    case 'Ended':
      return isCancelled ? 'Cancelled' : 'Ended';
    case 'Scheduled':
    default:
      return 'Start / Join';
  }
}

function formatScheduleLabel(
  startDate: Date | null,
  endDate: Date | null,
  timeZone: string | null | undefined,
  state: MeetingEmbedCardState,
): string {
  if (!startDate) {
    return state === 'Live' ? 'In progress' : 'Unscheduled instant meeting';
  }
  // Omitted / invalid zones resolve to the viewer's local zone — never a silent UTC fallback.
  return FormatMeetingRange(startDate, endDate, timeZone);
}

function formatCountdownLabel(
  state: MeetingEmbedCardState,
  startDate: Date | null,
  now: Date,
): string | null {
  if (!startDate || (state !== 'Scheduled' && state !== 'StartingSoon')) {
    return null;
  }
  const diffMinutes = Math.round((startDate.getTime() - now.getTime()) / MS_PER_MINUTE);
  if (diffMinutes <= 0) {
    return 'Starting now';
  }
  if (diffMinutes < MINUTES_PER_HOUR) {
    return `Starts in ${diffMinutes}m`;
  }
  const hours = Math.floor(diffMinutes / MINUTES_PER_HOUR);
  const remMin = diffMinutes % MINUTES_PER_HOUR;
  return remMin > 0 ? `Starts in ${hours}h ${remMin}m` : `Starts in ${hours}h`;
}
