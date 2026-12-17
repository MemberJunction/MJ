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
  /** Parsed epoch ms of `Segment.StartedAt`, when valid. */
  StartedAtMs: number | null;
  /** Parsed epoch ms of `Segment.EndedAt` (or `StartedAtMs + DurationSeconds * 1000`), when valid. */
  EndedAtMs: number | null;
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

/** How a recording segment plays: `audio`, `video`, or `null` when its media type is not playable in a browser. */
export type ReplaySegmentMediaKind = 'audio' | 'video' | null;

/**
 * Resolves how a segment plays from its MIME type first (an `audio/*` file is audio even in a composite recording),
 * then its recording mode. A MIME type that is neither audio nor video (e.g. a zip of per-track files) is not playable.
 */
export function ResolveReplaySegmentMediaKind(segment: Pick<MeetingReplaySegment, 'MimeType' | 'RecordingMode'>): ReplaySegmentMediaKind {
  const mime = (segment.MimeType ?? '').trim().toLowerCase();
  if (mime.startsWith('audio/')) {
    return 'audio';
  }
  if (mime.startsWith('video/') || mime === 'application/x-mpegurl' || mime === 'application/vnd.apple.mpegurl') {
    return 'video';
  }
  if (mime) {
    return null;
  }
  if (segment.RecordingMode === 'PerTrack') {
    return null;
  }
  return segment.RecordingMode === 'AudioOnly' ? 'audio' : 'video';
}

/**
 * Whether a segment can actually play here: `Ready`, with a resolved media URL, and a browser-playable media kind. A
 * ready segment whose file could not be resolved never produces an empty player.
 */
export function IsPlayableReplaySegment(segment: MeetingReplaySegment): boolean {
  return segment.Status === 'Ready' && Boolean(segment.MediaUrl?.trim()) && ResolveReplaySegmentMediaKind(segment) !== null;
}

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
    const startedAtMs = parseOptionalIsoMs(seg.StartedAt);
    const parsedEndedAtMs = parseOptionalIsoMs(seg.EndedAt);
    const explicitDuration = Number(seg.DurationSeconds ?? 0);
    const durationSec =
      Number.isFinite(explicitDuration) && explicitDuration > 0
        ? explicitDuration
        : startedAtMs != null && parsedEndedAtMs != null && parsedEndedAtMs > startedAtMs
          ? Math.round((parsedEndedAtMs - startedAtMs) / MS_PER_SECOND)
          : 0;
    const endedAtMs =
      parsedEndedAtMs ?? (startedAtMs != null && durationSec > 0 ? startedAtMs + durationSec * MS_PER_SECOND : null);

    entries.push({
      Segment: seg,
      PlaylistIndex: i,
      DurationSeconds: durationSec,
      CumulativeStartSeconds: cursorSec,
      CumulativeEndSeconds: cursorSec + durationSec,
      StartedAtMs: startedAtMs,
      EndedAtMs: endedAtMs,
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
 * Maps a transcript cue timestamp (`cueStartMs`, elapsed ms since `transcriptOriginMs` — e.g. meeting/scribe
 * start) onto the owning recording segment and local intra-segment offset.
 *
 * When segments carry valid wall-clock `StartedAtMs`/`EndedAtMs` timestamps, this accounts accurately for
 * late recording starts (lead-in before Segment 1) and paused gaps between Segment N and Segment N+1.
 * Cues spoken during a paused gap snap cleanly to the start of the next recorded segment; cues before
 * Segment 1 clamp to 0; cues after the final segment clamp to the end of the final segment.
 * Falls back to cumulative recording duration mapping when wall-clock timestamps are unavailable.
 */
export function ResolveTranscriptCueSeekTarget(
  playlist: readonly ReplayPlaylistEntry[],
  cueStartMs: number,
  transcriptOriginMs?: number | null,
): ReplaySeekTarget | null {
  if (playlist.length === 0) {
    return null;
  }
  const safeCueMs = Math.max(0, Number.isFinite(cueStartMs) ? cueStartMs : 0);
  const originMs = resolveEffectiveOriginMs(playlist, transcriptOriginMs);
  const hasWallClockBounds =
    originMs != null && playlist.every((entry) => entry.StartedAtMs != null && entry.EndedAtMs != null);

  if (!hasWallClockBounds || originMs == null) {
    return ResolveSegmentForTimestamp(playlist, safeCueMs / MS_PER_SECOND);
  }

  const cueWallMs = originMs + safeCueMs;
  const first = playlist[0];
  if (cueWallMs <= first.StartedAtMs!) {
    return { PlaylistIndex: 0, OffsetSeconds: 0, CumulativeSeconds: 0 };
  }

  for (let i = 0; i < playlist.length; i++) {
    const entry = playlist[i];
    const segStart = entry.StartedAtMs!;
    const segEnd = entry.EndedAtMs!;

    if (cueWallMs >= segStart && cueWallMs <= segEnd) {
      const rawOffset = (cueWallMs - segStart) / MS_PER_SECOND;
      const offset = entry.DurationSeconds > 0 ? Math.min(rawOffset, entry.DurationSeconds) : Math.max(0, rawOffset);
      return {
        PlaylistIndex: i,
        OffsetSeconds: offset,
        CumulativeSeconds: entry.CumulativeStartSeconds + offset,
      };
    }

    const next = playlist[i + 1];
    if (next && cueWallMs > segEnd && cueWallMs < next.StartedAtMs!) {
      // Spoken during a paused gap between Segment i and Segment i+1 — seek to the start of Segment i+1.
      return {
        PlaylistIndex: i + 1,
        OffsetSeconds: 0,
        CumulativeSeconds: next.CumulativeStartSeconds,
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
 * Converts a local playback position (`localOffsetSeconds` within `playlist[playlistIndex]`) back into
 * transcript timeline milliseconds (elapsed ms since `transcriptOriginMs`) so active cue highlighting stays
 * aligned across paused gaps and late recording starts.
 */
export function ResolveTranscriptMsForPlayback(
  playlist: readonly ReplayPlaylistEntry[],
  playlistIndex: number,
  localOffsetSeconds: number,
  transcriptOriginMs?: number | null,
): number {
  const entry = playlist[playlistIndex];
  const safeLocal = Math.max(0, Number.isFinite(localOffsetSeconds) ? localOffsetSeconds : 0);
  if (!entry) {
    return safeLocal * MS_PER_SECOND;
  }
  const originMs = resolveEffectiveOriginMs(playlist, transcriptOriginMs);
  if (originMs != null && entry.StartedAtMs != null) {
    return Math.max(0, entry.StartedAtMs - originMs + safeLocal * MS_PER_SECOND);
  }
  return Math.max(0, (entry.CumulativeStartSeconds + safeLocal) * MS_PER_SECOND);
}

/**
 * Finds the index of the active transcript cue for the given transcript timeline timestamp (ms).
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

/** Escapes WebVTT cue text so `&`, `<`, `>`, `-->`, and blank lines cannot corrupt or spoof cues. */
export function EscapeWebVttText(text: string): string {
  return (text ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

/** Escapes a WebVTT voice-tag speaker label (`<v Speaker>`) so delimiters or newlines cannot inject cue syntax. */
export function EscapeWebVttSpeaker(speaker: string): string {
  return (speaker ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .trim();
}

/** Generates a standards-compliant WebVTT document from transcript cues for closed-caption playback. */
export function BuildWebVttFromTranscriptCues(cues: readonly MeetingReplayTranscriptCue[]): string {
  const lines: string[] = ['WEBVTT', ''];
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];
    const start = FormatReplayWebVttTime(cue.StartMs);
    const end = FormatReplayWebVttTime(cue.EndMs > cue.StartMs ? cue.EndMs : cue.StartMs + MS_PER_SECOND);
    const speaker = EscapeWebVttSpeaker(cue.SpeakerLabel);
    const safeText = EscapeWebVttText(cue.Text);
    const body = speaker ? `<v ${speaker}>${safeText}` : safeText;
    lines.push(`${i + 1}`);
    lines.push(`${start} --> ${end}`);
    lines.push(body);
    lines.push('');
  }
  return lines.join('\n');
}

/**
 * Generates a segment-local WebVTT document for `entry`, filtering transcript cues that fall within
 * the segment's wall-clock (or cumulative) window and shifting cue timestamps so playback starts at
 * `00:00:00.000` for that specific `<video>` / `<audio>` element.
 */
export function BuildWebVttForSegment(
  cues: readonly MeetingReplayTranscriptCue[],
  entry: ReplayPlaylistEntry,
  transcriptOriginMs?: number | null,
  fallbackOriginMs?: number | null,
): string {
  if (cues.length === 0) {
    return 'WEBVTT\n';
  }
  const effectiveOriginMs =
    typeof transcriptOriginMs === 'number' && Number.isFinite(transcriptOriginMs)
      ? transcriptOriginMs
      : typeof fallbackOriginMs === 'number' && Number.isFinite(fallbackOriginMs)
        ? fallbackOriginMs
        : null;

  let segWindowStartMs: number;
  let segDurationMs: number;
  if (effectiveOriginMs != null && entry.StartedAtMs != null) {
    segWindowStartMs = entry.StartedAtMs - effectiveOriginMs;
    segDurationMs =
      entry.DurationSeconds > 0
        ? entry.DurationSeconds * MS_PER_SECOND
        : entry.EndedAtMs != null && entry.EndedAtMs > entry.StartedAtMs
          ? entry.EndedAtMs - entry.StartedAtMs
          : 0;
  } else {
    segWindowStartMs = entry.CumulativeStartSeconds * MS_PER_SECOND;
    segDurationMs = entry.DurationSeconds * MS_PER_SECOND;
  }
  const segWindowEndMs = segDurationMs > 0 ? segWindowStartMs + segDurationMs : Number.POSITIVE_INFINITY;

  const localCues: MeetingReplayTranscriptCue[] = [];
  for (const cue of cues) {
    const cueEnd = cue.EndMs > cue.StartMs ? cue.EndMs : cue.StartMs + MS_PER_SECOND;
    if (cueEnd <= segWindowStartMs || cue.StartMs >= segWindowEndMs) {
      continue;
    }
    const localStart = Math.max(0, cue.StartMs - segWindowStartMs);
    const rawLocalEnd = Math.max(localStart + 1, cueEnd - segWindowStartMs);
    const localEnd = segDurationMs > 0 ? Math.min(segDurationMs, rawLocalEnd) : rawLocalEnd;
    if (localEnd <= localStart) {
      continue;
    }
    localCues.push({
      ...cue,
      StartMs: localStart,
      EndMs: localEnd,
    });
  }
  return BuildWebVttFromTranscriptCues(localCues);
}

function parseOptionalIsoMs(iso?: string | null): number | null {
  if (!iso) {
    return null;
  }
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : null;
}

function resolveEffectiveOriginMs(
  playlist: readonly ReplayPlaylistEntry[],
  transcriptOriginMs?: number | null,
): number | null {
  if (typeof transcriptOriginMs === 'number' && Number.isFinite(transcriptOriginMs)) {
    return transcriptOriginMs;
  }
  return playlist[0]?.StartedAtMs ?? null;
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

/** One AI chapter of a meeting recap — a labelled jump point on the transcript timeline. */
export interface MeetingRecapChapter {
  ID: string;
  /** Short chapter title (e.g. `120-Seat Tier + SSO Decision`). */
  Label: string;
  /** Chapter start on the transcript timeline (same origin as {@link MeetingReplayTranscriptCue.StartMs}). */
  StartMs: number;
}

/** One decision, task, or MJ record update captured during a meeting. */
export interface MeetingRecapDecisionItem {
  ID: string;
  /** Headline (e.g. `Task Created: Send revised 120-seat MSA`). */
  Title: string;
  /** Supporting line (e.g. `Assigned to Elena Vance · Due Dec 18`). */
  Detail?: string | null;
  Kind?: 'decision' | 'task' | 'record_update';
  /** Entity of the MJ record this item created or updated, when it points at one. */
  EntityName?: string | null;
  /** Primary-key value (or compact URL segment) of that record. */
  RecordID?: string | null;
}

/** Most derived chapters in one recap: a glanceable pill row — longer meetings get wider chapters, not more pills. */
export const MAX_DERIVED_RECAP_CHAPTERS = 6;
/** Shortest derived chapter (60s): finer slices are noise, so short meetings get fewer chapters. */
export const MIN_DERIVED_RECAP_CHAPTER_MS = 60_000;
/** Words kept from the opening transcript line when titling a derived chapter. */
const DERIVED_CHAPTER_LABEL_WORDS = 6;

/** Titles a derived chapter from its opening transcript line (first few words, ellipsised). */
export function BuildRecapChapterLabel(text: string | null | undefined): string {
  const words = (text ?? '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return 'Discussion';
  }
  const head = words.slice(0, DERIVED_CHAPTER_LABEL_WORDS).join(' ').replace(/[.,;:!?]+$/, '');
  return words.length > DERIVED_CHAPTER_LABEL_WORDS ? `${head}…` : head;
}

/**
 * Derives Transcript Highlights (timestamp shortcuts, NOT semantic AI chapters) from transcript cues when the meeting
 * has no explicit chapter metadata: the transcript span is split
 * into equal windows (at most {@link MAX_DERIVED_RECAP_CHAPTERS}, each at least {@link MIN_DERIVED_RECAP_CHAPTER_MS}),
 * and each chapter starts at the first cue in its window, titled from that cue's opening words.
 */
export function DeriveMeetingRecapChapters(cues: readonly MeetingReplayTranscriptCue[]): MeetingRecapChapter[] {
  const sorted = cues.filter((c) => Number.isFinite(c.StartMs)).sort((a, b) => a.StartMs - b.StartMs);
  if (sorted.length === 0) {
    return [];
  }
  const first = sorted[0].StartMs;
  const lastCue = sorted[sorted.length - 1];
  const span = Math.max(0, Math.max(lastCue.EndMs, lastCue.StartMs) - first);
  const count = Math.min(MAX_DERIVED_RECAP_CHAPTERS, Math.max(1, Math.floor(span / MIN_DERIVED_RECAP_CHAPTER_MS)));
  const windowMs = span / count;
  const chapters: MeetingRecapChapter[] = [];
  let cursor = 0;
  for (let i = 0; i < count; i++) {
    const windowStart = first + i * windowMs;
    while (cursor < sorted.length && sorted[cursor].StartMs < windowStart) {
      cursor++;
    }
    const cue = sorted[cursor];
    if (!cue || chapters.some((c) => c.StartMs === cue.StartMs)) {
      continue;
    }
    chapters.push({ ID: `chapter-${cue.ID}`, Label: BuildRecapChapterLabel(cue.Text), StartMs: cue.StartMs });
  }
  return chapters;
}

/** Index of the chapter playing at `transcriptMs` (the last chapter starting at or before it), or `-1`. */
export function FindActiveChapterIndex(chapters: readonly MeetingRecapChapter[], transcriptMs: number | null): number {
  if (transcriptMs === null || !Number.isFinite(transcriptMs)) {
    return -1;
  }
  let active = -1;
  for (let i = 0; i < chapters.length; i++) {
    if (chapters[i].StartMs <= transcriptMs) {
      active = i;
    } else {
      break;
    }
  }
  return active;
}
