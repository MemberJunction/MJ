/**
 * Pure TypeScript view-model resolver for `<mj-meeting-card-widget>` and `<mj-meet-embed-card>`.
 * Computes lifecycle state (`Scheduled`, `StartingSoon`, `Live`, `Ended`, `RecordingReady`),
 * countdown copy, one-tap dial-in URI, and CTA enablement with zero Angular/MJ dependencies.
 */

import { FormatDialInDisplay, FormatDialInTelUri } from './meeting-dial-in';
import {
  FormatMeetingJoinUrl,
  IsValidIanaTimeZone,
  type MeetingScheduleAccessPolicy,
} from './meeting-schedule-draft';

/** Visual lifecycle state surfaced on an embedded meeting card. */
export type MeetingEmbedCardState =
  | 'Scheduled'
  | 'StartingSoon'
  | 'Live'
  | 'Ended'
  | 'RecordingReady';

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
  TranscriptID?: string | null;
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
  CanOpenReplay: boolean;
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
  const startDate = parseOptionalDate(input.ScheduledStartAt ?? input.StartedAt);
  const endDate = parseOptionalDate(input.ScheduledEndAt ?? input.EndedAt);
  const thresholdMin = Math.max(
    1,
    Math.floor(input.StartingSoonThresholdMinutes ?? DEFAULT_STARTING_SOON_THRESHOLD_MINUTES),
  );
  const state = resolveCardState(input, startDate, endDate, now, thresholdMin);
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
  const canOpenReplay = state === 'RecordingReady';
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
    WaitingRoomEnabled: Boolean(input.WaitingRoomEnabled),
    HasPasscode: Boolean(input.HasPasscode),
    IsRecording: Boolean(input.IsRecording),
  };
}

function resolveCardState(
  input: MeetingEmbedCardInput,
  startDate: Date | null,
  endDate: Date | null,
  now: Date,
  thresholdMinutes: number,
): MeetingEmbedCardState {
  if (input.Status === 'Live') {
    return 'Live';
  }
  const hasReplayArtifact = Boolean(
    input.HasRecording || input.RecordingUrl?.trim() || input.TranscriptID?.trim(),
  );
  if (input.Status === 'Ended') {
    return hasReplayArtifact ? 'RecordingReady' : 'Ended';
  }
  if (input.Status === 'Cancelled') {
    return 'Ended';
  }

  // Scheduled — treat past-end unstarted meetings as Ended (or RecordingReady if replay artifacts exist)
  if (endDate && now.getTime() > endDate.getTime()) {
    return hasReplayArtifact ? 'RecordingReady' : 'Ended';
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
  const tz = IsValidIanaTimeZone(timeZone) ? timeZone!.trim() : 'UTC';
  try {
    const startFmt = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
    if (!endDate) {
      return startFmt.format(startDate);
    }
    const endFmt = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hour: 'numeric',
      minute: '2-digit',
    });
    return `${startFmt.format(startDate)} – ${endFmt.format(endDate)}`;
  } catch {
    return endDate
      ? `${startDate.toISOString()} – ${endDate.toISOString()}`
      : startDate.toISOString();
  }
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

function parseOptionalDate(value: Date | string | null | undefined): Date | null {
  if (!value) {
    return null;
  }
  const d = value instanceof Date ? value : new Date(value);
  return Number.isFinite(d.getTime()) ? d : null;
}
