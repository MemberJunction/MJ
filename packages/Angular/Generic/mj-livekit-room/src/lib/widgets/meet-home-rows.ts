import { RunView, type IMetadataProvider } from '@memberjunction/core';
import { EscapeSQLString, UUIDMap } from '@memberjunction/global';
import type { MeetingInfo } from '@memberjunction/graphql-dataprovider';
import {
  ARTIFACT_BADGE_LABELS,
  FormatMeetingJoinUrl,
  FormatMeetingRange,
  FormatMeetingTimestamp,
  GetMeetAgentBehaviorPreset,
  MJ_WHITEBOARD_ARTIFACT_TYPE_ID,
  ParseMeetingDate,
  ParseWhiteboardArtifactMeetingMarker,
  ResolveMeetPublicBaseUrl,
  ResolveMeetingArtifactReadiness,
  WHITEBOARD_ARTIFACT_MEETING_MARKER_PREFIX,
  type ArtifactBadgeKind,
  type MeetingEmbedCardTone,
  type MeetingRecordingMediaKind,
} from '@memberjunction/livekit-room-core';
import { ResolveReplaySegmentMediaKind, type MeetingReplaySegment } from '../replay/meeting-replay-utils';

/**
 * Pure view-model builders for MJ Meet Home (the agenda list and the Recent Meeting Memory / Library list). They keep
 * the Explorer surface thin: the surface hands meetings in and renders the rows these return. Every timestamp goes
 * through `FormatMeetingTimestamp` (viewer's local zone), and every post-call badge comes from
 * `ResolveMeetingArtifactReadiness`, so a meeting with no playable recording never offers a replay.
 */

/** Playable-recording readiness of one meeting, from its `MJ: Meeting Recording Segments`. */
export interface MeetRecordingFlags {
  /** A segment is `Ready` with a file of a playable media kind: the recap has a recording. */
  HasRecording: boolean;
  /**
   * Whether a playable segment carries video. `false` = sound only (`Audio + Recap`); omitted reads as video (a host
   * that only knows "there is a recording").
   */
  HasVideo?: boolean;
  /** A segment is still recording or processing. */
  RecordingProcessing: boolean;
  /** The meeting has a saved chat archive (memory to read even without video or a transcript). */
  HasChat?: boolean;
  /** The meeting has a saved whiteboard (memory to open even without video or a transcript). */
  HasWhiteboard?: boolean;
}

/** One meeting fed to the row builders: a core meeting, or a business meeting with no core room. */
export interface MeetHomeRowSource {
  /** Stable row key. */
  Key: string;
  Title: string;
  /** `Scheduled` / `Live` / `Ended` / `Cancelled` (business meetings may carry their own words). */
  Status: string;
  StartAt: string | null;
  EndAt: string | null;
  /** The core meeting, or `null` for a business meeting that has no MJ Meet room. */
  Meeting: MeetingInfo | null;
}

/** One row of Meet Home's agenda (live and upcoming meetings). */
export interface MeetAgendaRow {
  Key: string;
  Title: string;
  Meeting: MeetingInfo | null;
  /** The meeting is live now. */
  IsLive: boolean;
  /** The time column's main line (`Now`, or the local start time). */
  TimeLabel: string;
  /** The time column's second line (the local time range, or the duration). */
  TimeDetail: string;
  /** The day the meeting is on, when it is not today (e.g. `Dec 18, 2026`); `''` for today. */
  DayLabel: string;
  /** Whether the row offers Join (a core meeting that is live or scheduled). */
  CanJoin: boolean;
  /** Sort key: live first, then by start time, unscheduled last. */
  SortTimestamp: number;
}

/** The honest post-call badge shown on a past meeting. */
export interface MeetMemoryBadge {
  Kind: ArtifactBadgeKind;
  /** `Video + Recap` / `Notes only` / `Processing` / `No recording`. */
  Label: string;
  Tone: MeetingEmbedCardTone;
  Icon: string;
}

/** One row of Recent Meeting Memory / the Library. */
export interface MeetMemoryRow {
  Key: string;
  Title: string;
  Meeting: MeetingInfo | null;
  /** When it happened, in the viewer's local time, with its duration when known (`Dec 14, 11:15 AM · 14m`). */
  WhenLabel: string;
  Badge: MeetMemoryBadge;
  /** The recap CTA (`Open Recap` with video, `Read Notes` with notes only), or `null` when there is nothing to open. */
  ActionLabel: string | null;
  /** Sort key (epoch ms of the meeting's start, newest first). */
  SortTimestamp: number;
}

/** The Library's badge filter. */
export type MeetMemoryFilter = 'all' | 'video_recap' | 'audio_recap' | 'notes_only' | 'no_recording';

/** The Library's filter chips, in display order. */
export const MEET_MEMORY_FILTERS: ReadonlyArray<{ Value: MeetMemoryFilter; Label: string }> = [
  { Value: 'all', Label: 'All' },
  { Value: 'video_recap', Label: ARTIFACT_BADGE_LABELS.video_recap },
  { Value: 'audio_recap', Label: ARTIFACT_BADGE_LABELS.audio_recap },
  { Value: 'notes_only', Label: ARTIFACT_BADGE_LABELS.notes_only },
  { Value: 'no_recording', Label: ARTIFACT_BADGE_LABELS.no_recording },
];

/** How many recent meetings Meet Home's side panel lists before "View all" (the mockup's at-a-glance panel). */
export const MEET_HOME_RECENT_MEMORY_COUNT = 5; // Side panel shows the latest few; the Library lists them all

const MS_PER_MINUTE = 60_000; // Minutes ↔ milliseconds for durations

const BADGE_TONES: Readonly<Record<ArtifactBadgeKind, MeetingEmbedCardTone>> = {
  video_recap: 'success',
  audio_recap: 'success',
  notes_only: 'info',
  processing: 'warning',
  no_recording: 'neutral',
};

/**
 * The memory row's action per badge. Every past MJ meeting opens: even with no recording or notes, its recap shows any
 * saved whiteboards and chat (or says plainly that nothing was captured).
 */
const MEMORY_ACTION_LABELS: Readonly<Record<ArtifactBadgeKind, string>> = {
  video_recap: 'Open Recap',
  audio_recap: 'Open Recap',
  notes_only: 'Read Notes',
  processing: 'View details',
  no_recording: 'View details',
};

const BADGE_ICONS: Readonly<Record<ArtifactBadgeKind, string>> = {
  video_recap: 'fa-solid fa-play',
  audio_recap: 'fa-solid fa-headphones',
  notes_only: 'fa-regular fa-file-lines',
  processing: 'fa-solid fa-hourglass-half',
  no_recording: 'fa-solid fa-ban',
};

/** Whether a source is in the past (ended / cancelled, or a business meeting whose end has passed). */
export function IsPastMeetHomeSource(source: MeetHomeRowSource, now: Date): boolean {
  const status = source.Status.trim().toLowerCase();
  if (status === 'live') {
    return false;
  }
  if (status === 'ended' || status === 'cancelled' || status === 'completed') {
    return true;
  }
  if (source.Meeting) {
    // An MJ meeting still `Scheduled` after its scheduled end never happened: it is over, exactly as the embed card
    // classifies it (Ended), so it leaves the agenda for the memory list.
    const scheduledEnd = ParseMeetingDate(source.EndAt);
    return !!scheduledEnd && scheduledEnd.getTime() < now.getTime();
  }
  const end = ParseMeetingDate(source.EndAt) ?? ParseMeetingDate(source.StartAt);
  return !!end && end.getTime() < now.getTime();
}

/**
 * Builds the agenda: live meetings first, then upcoming ones by start time (meetings with no start time last). Past
 * meetings are left out (they belong to the memory list).
 */
export function BuildMeetAgendaRows(sources: readonly MeetHomeRowSource[], now: Date, timeZone?: string | null): MeetAgendaRow[] {
  return sources
    .filter((s) => !IsPastMeetHomeSource(s, now))
    .map((s) => buildAgendaRow(s, now, timeZone))
    .sort((a, b) => a.SortTimestamp - b.SortTimestamp);
}

function buildAgendaRow(source: MeetHomeRowSource, now: Date, timeZone?: string | null): MeetAgendaRow {
  const isLive = source.Status.trim().toLowerCase() === 'live';
  const start = ParseMeetingDate(source.StartAt);
  const end = ParseMeetingDate(source.EndAt);
  const startTime = start ? FormatMeetingTimestamp(start, { Style: 'time', TimeZone: timeZone }) : '';
  const range = start && end ? `${startTime} – ${FormatMeetingTimestamp(end, { Style: 'time', TimeZone: timeZone })}` : startTime;
  const sameDay = start ? FormatMeetingTimestamp(start, { Style: 'date', TimeZone: timeZone }) === FormatMeetingTimestamp(now, { Style: 'date', TimeZone: timeZone }) : true;
  return {
    Key: source.Key,
    Title: source.Title,
    Meeting: source.Meeting,
    IsLive: isLive,
    TimeLabel: isLive ? 'Now' : startTime || 'Unscheduled',
    TimeDetail: isLive ? range : formatDuration(start, end),
    DayLabel: !isLive && start && !sameDay ? FormatMeetingTimestamp(start, { Style: 'date', TimeZone: timeZone }) : '',
    CanJoin: !!source.Meeting && (isLive || source.Status.trim().toLowerCase() === 'scheduled'),
    SortTimestamp: isLive ? Number.MIN_SAFE_INTEGER : (start?.getTime() ?? Number.MAX_SAFE_INTEGER),
  };
}

/** Builds the memory rows for past meetings, newest first, each with its honest artifact badge. */
export function BuildMeetMemoryRows(
  sources: readonly MeetHomeRowSource[],
  recordingFlags: UUIDMap<MeetRecordingFlags>,
  now: Date,
  timeZone?: string | null,
): MeetMemoryRow[] {
  return sources
    .filter((s) => IsPastMeetHomeSource(s, now))
    .map((s) => buildMemoryRow(s, s.Meeting ? recordingFlags.Get(s.Meeting.ID) : undefined, timeZone))
    .sort((a, b) => b.SortTimestamp - a.SortTimestamp);
}

/** The honest badge for a meeting from its recording flags and its transcript. */
export function ResolveMeetMemoryBadge(meeting: MeetingInfo | null, flags: MeetRecordingFlags | undefined): MeetMemoryBadge {
  const readiness = ResolveMeetingArtifactReadiness({
    HasRecording: flags?.HasRecording ?? false,
    RecordingProcessing: flags?.RecordingProcessing ?? false,
    RecordingMediaKind: flags?.HasRecording && flags.HasVideo === false ? 'audio' : 'video',
    TranscriptID: meeting?.TranscriptID ?? null,
    HasNotes: flags?.HasChat ?? false,
    HasWhiteboard: flags?.HasWhiteboard ?? false,
  });
  return {
    Kind: readiness.Kind,
    Label: ARTIFACT_BADGE_LABELS[readiness.Kind],
    Tone: BADGE_TONES[readiness.Kind],
    Icon: BADGE_ICONS[readiness.Kind],
  };
}

function buildMemoryRow(source: MeetHomeRowSource, flags: MeetRecordingFlags | undefined, timeZone?: string | null): MeetMemoryRow {
  const meeting = source.Meeting;
  const start = ParseMeetingDate(meeting?.StartedAt ?? source.StartAt);
  const end = ParseMeetingDate(meeting?.EndedAt ?? source.EndAt);
  const badge = ResolveMeetMemoryBadge(meeting, flags);
  const when = start ? FormatMeetingTimestamp(start, { Style: 'date-time', TimeZone: timeZone }) : 'Date unknown';
  const duration = formatDuration(start, end);
  return {
    Key: source.Key,
    Title: source.Title,
    Meeting: meeting,
    WhenLabel: duration ? `${when} · ${duration}` : when,
    Badge: badge,
    ActionLabel: !meeting ? null : MEMORY_ACTION_LABELS[badge.Kind],
    SortTimestamp: start?.getTime() ?? 0,
  };
}

/** Filters memory rows by badge and a free-text title search (case-insensitive). */
export function FilterMeetMemoryRows(rows: readonly MeetMemoryRow[], filter: MeetMemoryFilter, search: string): MeetMemoryRow[] {
  const needle = search.trim().toLowerCase();
  return rows.filter((r) => (filter === 'all' || r.Badge.Kind === filter) && (!needle || r.Title.toLowerCase().includes(needle)));
}

/** `45 min` / `1h 30m` between two dates, or `''` when either is missing or the span is not positive. */
function formatDuration(start: Date | null, end: Date | null): string {
  if (!start || !end || end.getTime() <= start.getTime()) {
    return '';
  }
  const minutes = Math.round((end.getTime() - start.getTime()) / MS_PER_MINUTE);
  if (minutes < 60) {
    return `${minutes} min`;
  }
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours}h ${rest}m` : `${hours}h`;
}

/** The `/meet/<code>` join link for a meeting, or `null` when it has no join code. */
export function BuildMeetJoinLink(meeting: MeetingInfo | null, baseUrl?: string | null): string | null {
  const code = meeting?.JoinCode?.trim();
  return code ? FormatMeetingJoinUrl(code, baseUrl) : null;
}

/**
 * Loads playable-recording readiness for many meetings in ONE query (`MJ: Meeting Recording Segments`), so the memory
 * list shows honest badges without probing each meeting. Best-effort: a failed query reads as "no recording".
 */
export async function LoadMeetRecordingFlags(
  provider: IMetadataProvider,
  meetingIds: readonly string[],
): Promise<UUIDMap<MeetRecordingFlags>> {
  const flags = new UUIDMap<MeetRecordingFlags>();
  const ids = meetingIds.map((id) => id.trim()).filter((id) => id.length > 0);
  if (ids.length === 0) {
    return flags;
  }
  const inList = ids.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
  const user = provider.CurrentUser;
  const [segments, chats, boards] = await RunView.FromMetadataProvider(provider).RunViews(
    [
      { EntityName: 'MJ: Meeting Recording Segments', ExtraFilter: `MeetingID IN (${inList})`, Fields: ['MeetingID', 'Status', 'FileID', 'RecordingMode', 'MimeType'], ResultType: 'simple' },
      { EntityName: 'MJ: Meeting Chat Messages', ExtraFilter: `MeetingID IN (${inList}) AND IsDeleted = 0`, Fields: ['MeetingID'], ResultType: 'simple' },
      {
        EntityName: 'MJ: Artifacts',
        ExtraFilter: `TypeID = '${MJ_WHITEBOARD_ARTIFACT_TYPE_ID}' AND Description LIKE '%${WHITEBOARD_ARTIFACT_MEETING_MARKER_PREFIX}%'`,
        Fields: ['Description'],
        ResultType: 'simple',
      },
    ],
    user,
  );
  applySegmentFlags(flags, segments?.Success ? (segments.Results as RecordingSegmentRow[]) : []);
  for (const row of chats?.Success ? (chats.Results as { MeetingID: string }[]) : []) {
    flags.Set(row.MeetingID, { ...defaultFlags(flags.Get(row.MeetingID)), HasChat: true });
  }
  const wanted = new UUIDMap<true>(ids.map((id) => [id, true] as const));
  for (const row of boards?.Success ? (boards.Results as { Description: string | null }[]) : []) {
    const meetingId = ParseWhiteboardArtifactMeetingMarker(row.Description);
    if (meetingId && wanted.Has(meetingId)) {
      flags.Set(meetingId, { ...defaultFlags(flags.Get(meetingId)), HasWhiteboard: true });
    }
  }
  return flags;
}

interface RecordingSegmentRow {
  MeetingID: string;
  Status: string;
  FileID: string | null;
  RecordingMode?: string | null;
  MimeType?: string | null;
}

function defaultFlags(current: MeetRecordingFlags | undefined): MeetRecordingFlags {
  return current ?? { HasRecording: false, RecordingProcessing: false };
}

/**
 * Folds segment rows into per-meeting flags. Only a `Ready` segment with a file AND a browser-playable media kind
 * counts as a recording (an unplayable per-track or unknown file never earns `Video + Recap`); a playable video
 * segment makes the badge `Video + Recap`, sound-only segments make it `Audio + Recap`.
 */
function applySegmentFlags(flags: UUIDMap<MeetRecordingFlags>, segments: readonly RecordingSegmentRow[]): void {
  for (const segment of segments) {
    const current = defaultFlags(flags.Get(segment.MeetingID));
    const media = ClassifyMeetRecordingSegment(segment);
    const ready = media !== null;
    const processing = segment.Status === 'Processing' || segment.Status === 'Recording';
    const hasRecording = current.HasRecording || ready;
    flags.Set(segment.MeetingID, {
      ...current,
      HasRecording: hasRecording,
      HasVideo: hasRecording ? Boolean(current.HasVideo) || media === 'video' : undefined,
      RecordingProcessing: (current.RecordingProcessing || processing) && !hasRecording,
    });
  }
}

/**
 * The playable media a recording segment carries, or `null` when it cannot play (not `Ready`, no file, or a media kind
 * the browser cannot play, such as raw per-track egress).
 */
export function ClassifyMeetRecordingSegment(segment: {
  Status: string;
  FileID?: string | null;
  RecordingMode?: string | null;
  MimeType?: string | null;
}): MeetingRecordingMediaKind | null {
  if (segment.Status !== 'Ready' || !segment.FileID) {
    return null;
  }
  return ResolveReplaySegmentMediaKind({
    MimeType: segment.MimeType ?? undefined,
    RecordingMode: normalizeRecordingMode(segment.RecordingMode),
  });
}

/** Narrows a raw `RecordingMode` string onto the segment entity's union (unknown → `Composite`). */
function normalizeRecordingMode(mode: string | null | undefined): MeetingReplaySegment['RecordingMode'] {
  return mode === 'AudioOnly' || mode === 'PerTrack' ? mode : 'Composite';
}

/**
 * The absolute base URL shared Meet links are built on: a relative deployment base path (`<base href>` or a configured
 * `ExplorerBaseUrl`) anchored to the browser's origin, so a copied link or `.ics` invite works outside the app.
 */
export function ResolveMeetShareBaseUrl(baseUrl: string | null | undefined): string | null {
  const origin = typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null' ? window.location.origin : null;
  return ResolveMeetPublicBaseUrl(baseUrl, origin);
}

/** The schedule confirmation shown after a meeting is scheduled or edited (Meet Home never forces the Green Room). */
export interface MeetHomeScheduleConfirmation {
  /** The scheduled time range in the viewer's local time zone, or `No start time set`. */
  WhenLabel: string;
  /** `true` invites were emailed, `false` they were not, `null` unknown (an edit). */
  InviteSent: boolean | null;
  /** One plain sentence about invite delivery. */
  InviteStatus: string;
  /** The `/meet/<code>` join link, when the meeting has a code. */
  JoinUrl: string | null;
  /** The generated `.ics` invite, when there is one to download. */
  IcsContent: string | null;
  /** Whether this confirms an edit rather than a new meeting. */
  IsEdit: boolean;
}

/** Builds the schedule confirmation's view model (local-time range, invite status line, join link). */
export function BuildMeetScheduleConfirmation(
  meeting: MeetingInfo,
  details: { InviteSent: boolean | null; IcsContent: string | null; IsEdit: boolean },
  baseUrl?: string | null,
  timeZone?: string | null,
): MeetHomeScheduleConfirmation {
  const when = FormatMeetingRange(meeting.ScheduledStartAt ?? null, meeting.ScheduledEndAt ?? null, timeZone);
  return {
    WhenLabel: when || 'No start time set',
    InviteSent: details.InviteSent,
    InviteStatus: describeInviteDelivery(details.InviteSent),
    JoinUrl: BuildMeetJoinLink(meeting, baseUrl),
    IcsContent: details.IcsContent,
    IsEdit: details.IsEdit,
  };
}

function describeInviteDelivery(inviteSent: boolean | null): string {
  if (inviteSent === true) {
    return 'Calendar invites were emailed to your guests.';
  }
  if (inviteSent === false) {
    return 'Invites were not emailed. Share the join link or the .ics file with your guests.';
  }
  return 'Changes saved. Guests see the updated details when they open the meeting.';
}

/** The compact PiP's AI status line (`Sage · On Cue`), or `null` for a people-only call. */
export function BuildMeetAiAgentStatus(agentName: string | null | undefined, behaviorMode: string | null | undefined): string | null {
  const name = agentName?.trim();
  return name ? `${name} · ${GetMeetAgentBehaviorPreset(behaviorMode).Label}` : null;
}
