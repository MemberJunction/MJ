import { UUIDsEqual } from '@memberjunction/global';
import type { MeetingInfo, MeetingRecordingSegmentInfo } from '@memberjunction/graphql-dataprovider';

/** Recording segment enriched with an optional resolved pre-authenticated streaming URL. */
export interface MeetingReplaySegment extends MeetingRecordingSegmentInfo {
  /** Resolved pre-authenticated streaming URL minted via MJ Storage (`MintMediaAccessUrl`). */
  MediaUrl?: string | null;
}

/** A single speaker-diarized transcript cue rendered in the synced replay drawer. */
export interface MeetingReplayTranscriptCue {
  ID: string;
  Sequence: number;
  StartMs: number;
  EndMs: number;
  SpeakerLabel: string;
  Text: string;
}

/** A persisted meeting chat message rendered in the replay Chat Archive tab. */
export interface MeetingReplayChatItem {
  ID: string;
  SenderDisplayName: string;
  Body: string;
  SentAt: string;
  Scope: 'Everyone' | 'DM';
}

/** A saved whiteboard artifact snapshot associated with a meeting. */
export interface MeetingReplayWhiteboardItem {
  ArtifactID: string;
  VersionID?: string;
  Name: string;
  Description?: string | null;
  CreatedAt?: string | null;
  SnapshotJson?: string | null;
}

/** One entry in a multi-segment seamless replay playlist with cumulative timeline bounds. */
export interface ReplayPlaylistEntry {
  Segment: MeetingReplaySegment;
  PlaylistIndex: number;
  DurationSeconds: number;
  CumulativeStartSeconds: number;
  CumulativeEndSeconds: number;
}

/** Resolved playback target when seeking a cumulative timeline timestamp across multi-segment playlists. */
export interface ReplaySeekTarget {
  PlaylistIndex: number;
  OffsetSeconds: number;
  CumulativeSeconds: number;
}

/** Milliseconds per second conversion factor. */
const MS_PER_SECOND = 1_000; // Time unit conversion: 1s = 1000ms
/** Seconds per minute conversion factor. */
const SECONDS_PER_MINUTE = 60; // Time unit conversion: 1m = 60s
/** Seconds per hour conversion factor. */
const SECONDS_PER_HOUR = 3_600; // Time unit conversion: 1h = 3600s

/**
 * Builds an ordered multi-segment playlist from `Ready` segments sorted by `SegmentIndex ASC`,
 * computing cumulative start/end seconds for seamless cross-segment seeking and auto-advance.
 */
export function BuildReplayPlaylist(segments: readonly MeetingReplaySegment[]): ReplayPlaylistEntry[] {
  const ready = segments
    .filter((s) => s.Status === 'Ready')
    .slice()
    .sort((a, b) => a.SegmentIndex - b.SegmentIndex);

  const entries: ReplayPlaylistEntry[] = [];
  let cursorSec = 0;
  for (let i = 0; i < ready.length; i++) {
    const seg = ready[i];
    const durationSec = Math.max(0, Number(seg.DurationSeconds ?? 0));
    entries.push({
      Segment: seg,
      PlaylistIndex: i,
      DurationSeconds: durationSec,
      CumulativeStartSeconds: cursorSec,
      CumulativeEndSeconds: cursorSec + durationSec,
    });
    cursorSec += durationSec;
  }
  return entries;
}

/**
 * Maps a cumulative timeline timestamp (in seconds) onto the owning playlist segment and
 * intra-segment playback offset. Clamps negative values to 0 and timestamps past the end
 * to the final segment.
 */
export function ResolveSegmentForTimestamp(
  playlist: readonly ReplayPlaylistEntry[],
  cumulativeSeconds: number,
): ReplaySeekTarget | null {
  if (playlist.length === 0) {
    return null;
  }
  const safeTarget = Math.max(0, Number.isFinite(cumulativeSeconds) ? cumulativeSeconds : 0);

  for (let i = 0; i < playlist.length; i++) {
    const entry = playlist[i];
    const isLast = i === playlist.length - 1;
    if (safeTarget < entry.CumulativeEndSeconds || isLast || entry.DurationSeconds === 0) {
      const rawOffset = Math.max(0, safeTarget - entry.CumulativeStartSeconds);
      const clampedOffset =
        entry.DurationSeconds > 0 ? Math.min(rawOffset, entry.DurationSeconds) : rawOffset;
      return {
        PlaylistIndex: i,
        OffsetSeconds: clampedOffset,
        CumulativeSeconds: safeTarget,
      };
    }
  }

  const last = playlist[playlist.length - 1];
  return {
    PlaylistIndex: playlist.length - 1,
    OffsetSeconds: last.DurationSeconds,
    CumulativeSeconds: last.CumulativeEndSeconds,
  };
}

/**
 * Finds the index of the active transcript cue for the given cumulative playback timestamp (ms).
 * Returns `-1` when no cue spans the timestamp.
 */
export function FindActiveCueIndex(
  cues: readonly MeetingReplayTranscriptCue[],
  cumulativeMs: number,
): number {
  if (cues.length === 0 || !Number.isFinite(cumulativeMs) || cumulativeMs < 0) {
    return -1;
  }
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];
    const end = cue.EndMs > cue.StartMs ? cue.EndMs : cue.StartMs + MS_PER_SECOND;
    if (cumulativeMs >= cue.StartMs && cumulativeMs <= end) {
      return i;
    }
  }
  return -1;
}

/** Formats a timestamp in seconds as `MM:SS` (or `H:MM:SS` when >= 1 hour). */
export function FormatReplayTimestamp(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(totalSeconds) ? totalSeconds : 0));
  const hours = Math.floor(safe / SECONDS_PER_HOUR);
  const minutes = Math.floor((safe % SECONDS_PER_HOUR) / SECONDS_PER_MINUTE);
  const seconds = safe % SECONDS_PER_MINUTE;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** Formats a millisecond offset into a WebVTT timestamp (`HH:MM:SS.mmm`). */
export function FormatReplayWebVttTime(ms: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(ms) ? ms : 0));
  const hours = Math.floor(safe / (SECONDS_PER_HOUR * MS_PER_SECOND));
  const minutes = Math.floor((safe % (SECONDS_PER_HOUR * MS_PER_SECOND)) / (SECONDS_PER_MINUTE * MS_PER_SECOND));
  const seconds = Math.floor((safe % (SECONDS_PER_MINUTE * MS_PER_SECOND)) / MS_PER_SECOND);
  const millis = safe % MS_PER_SECOND;
  return (
    `${String(hours).padStart(2, '0')}:` +
    `${String(minutes).padStart(2, '0')}:` +
    `${String(seconds).padStart(2, '0')}.` +
    `${String(millis).padStart(3, '0')}`
  );
}

/** Generates a standards-compliant WebVTT document from transcript cues for closed-caption playback. */
export function BuildWebVttFromTranscriptCues(cues: readonly MeetingReplayTranscriptCue[]): string {
  const lines: string[] = ['WEBVTT', ''];
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];
    const start = FormatReplayWebVttTime(cue.StartMs);
    const end = FormatReplayWebVttTime(cue.EndMs > cue.StartMs ? cue.EndMs : cue.StartMs + MS_PER_SECOND);
    const speaker = cue.SpeakerLabel.trim();
    const body = speaker ? `<v ${speaker}>${cue.Text}` : cue.Text;
    lines.push(`${i + 1}`);
    lines.push(`${start} --> ${end}`);
    lines.push(body);
    lines.push('');
  }
  return lines.join('\n');
}

/**
 * Defense-in-depth client-side mirror of the server/RLS participant access check.
 * Allows replay ONLY when the authenticated user is the meeting `HostUserID` or an unbanned
 * `MeetingParticipant`. Server GraphQL & database native RLS enforce the authoritative gate.
 */
export function CanUserAccessMeetingReplay(
  meeting: MeetingInfo | null | undefined,
  currentUserId: string | null | undefined,
): boolean {
  if (!meeting || !currentUserId?.trim()) {
    return false;
  }
  if (UUIDsEqual(meeting.HostUserID, currentUserId)) {
    return true;
  }
  const participants = meeting.Participants ?? [];
  return participants.some(
    (p) => Boolean(p.UserID) && !p.BannedAt && UUIDsEqual(p.UserID, currentUserId),
  );
}
