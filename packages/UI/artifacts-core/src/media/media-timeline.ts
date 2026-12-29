/**
 * Pure L0 derived master timeline calculator and zero-copy beat/line reassignment helpers
 * for `MediaProjectSpec` (Audio and Video productions).
 */

import {
  CompareOrderKeys,
  GenerateOrderKeyBetween,
  SortByOrderKey,
  type OrderKeyGenerationOptions,
} from './media-order-key.js';
import {
  MEDIA_TICKS_PER_SECOND,
  type MediaAudioTrackKind,
  type MediaAudioTrackSpec,
  type MediaBeatSpec,
  type MediaNarrationLineMeta,
  type MediaProjectSpec,
  type VideoImportedTimingSnapshot,
} from './media-project-spec.js';

/** Derived timeline span for a single active beat on the master timeline. */
export interface MediaTimelineBeatEntry {
  BeatID: string;
  Index: number;
  OrderKey: string;
  Label: string;
  StartTicks: number;
  EndTicks: number;
  DurationTicks: number;
  StartSeconds: number;
  EndSeconds: number;
  DurationSeconds: number;
  LineIDs: string[];
}

/** Derived timeline span for a single active narration line on the master timeline. */
export interface MediaTimelineLineEntry {
  LineID: string;
  BeatID: string;
  OrderKey: string;
  StartTicks: number;
  EndTicks: number;
  DurationTicks: number;
  StartSeconds: number;
  EndSeconds: number;
  DurationSeconds: number;
  Text: string;
}

/** Derived timeline span for a single active audio track or cue on the master timeline. */
export interface MediaTimelineAudioTrackEntry {
  TrackID: string;
  OrderKey: string;
  Kind: MediaAudioTrackKind;
  Label?: string;
  CueKind?: MediaAudioTrackSpec['CueKind'];
  BeatID?: string;
  StartTicks: number;
  EndTicks: number;
  DurationTicks?: number;
  StartSeconds: number;
  EndSeconds: number;
  DurationSeconds?: number;
}

/** Complete derived master timeline calculated deterministically from active beats, lines, and tracks. */
export interface MediaMasterTimeline {
  TicksPerSecond: number;
  TotalDurationTicks: number;
  TotalDurationSeconds: number;
  Beats: MediaTimelineBeatEntry[];
  Lines: MediaTimelineLineEntry[];
  Tracks: MediaTimelineAudioTrackEntry[];
  BeatsById: Record<string, MediaTimelineBeatEntry>;
  LinesById: Record<string, MediaTimelineLineEntry>;
  TracksById: Record<string, MediaTimelineAudioTrackEntry>;
}

/** Internal extraction of timeline maps from an Audio or Video MediaProjectSpec. */
interface TimelineCollections {
  BeatsById: Record<string, MediaBeatSpec>;
  NarrationLinesById: Record<string, string>;
  LineMetaById: Record<string, MediaNarrationLineMeta>;
  AudioTracksById: Record<string, MediaAudioTrackSpec>;
}

function extractTimelineCollections(spec: MediaProjectSpec): TimelineCollections | null {
  if (spec.MediaKind === 'audio') {
    return {
      BeatsById: spec.Audio.BeatsById,
      NarrationLinesById: spec.Audio.NarrationLinesById,
      LineMetaById: spec.Audio.LineMetaById,
      AudioTracksById: spec.Audio.AudioTracksById,
    };
  }
  if (spec.MediaKind === 'video') {
    return {
      BeatsById: spec.Video.BeatsById,
      NarrationLinesById: spec.Video.NarrationLinesById,
      LineMetaById: spec.Video.LineMetaById,
      AudioTracksById: spec.Video.AudioTracksById,
    };
  }
  return null;
}

function isRecordActive(deletedAt: unknown): boolean {
  if (deletedAt === undefined || deletedAt === null) {
    return true;
  }
  if (typeof deletedAt !== 'string') {
    return false;
  }
  return deletedAt.trim().length === 0;
}

function toSafeTicks(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return 0;
  }
  return Math.round(value);
}

function ticksToSeconds(ticks: number, ticksPerSecond: number): number {
  return ticks / ticksPerSecond;
}

function resolveBeatStartTicks(beat: MediaBeatSpec, index: number, cursorTicks: number): number {
  if (index === 0) {
    // First beat always starts at 0 so reordering a beat to first never violates start-at-zero rules
    return 0;
  }
  if (beat.GapBeforeTicks !== undefined) {
    return cursorTicks + toSafeTicks(beat.GapBeforeTicks);
  }
  if (beat.StartTicksOverride !== undefined) {
    return Math.max(cursorTicks, toSafeTicks(beat.StartTicksOverride));
  }
  return cursorTicks;
}

function groupActiveLinesByBeat(
  lineMetaById: Record<string, MediaNarrationLineMeta>,
): Map<string, MediaNarrationLineMeta[]> {
  const grouped = new Map<string, MediaNarrationLineMeta[]>();
  for (const meta of Object.values(lineMetaById)) {
    if (!meta || !isRecordActive(meta.DeletedAt)) {
      continue;
    }
    const list = grouped.get(meta.BeatID);
    if (list) {
      list.push(meta);
    } else {
      grouped.set(meta.BeatID, [meta]);
    }
  }
  for (const [beatId, lines] of grouped.entries()) {
    grouped.set(
      beatId,
      SortByOrderKey(lines, (a, b) => CompareOrderKeys(a.LineID, b.LineID)),
    );
  }
  return grouped;
}

function resolveLineStartTicks(
  beatStartTicks: number,
  cursorTicks: number,
  meta: MediaNarrationLineMeta,
): number {
  const pauseBefore = toSafeTicks(meta.PauseBeforeTicks);
  const sequentialStart = cursorTicks + pauseBefore;
  if (meta.OffsetInBeatTicks !== undefined) {
    return Math.max(sequentialStart, beatStartTicks + toSafeTicks(meta.OffsetInBeatTicks));
  }
  if (meta.StartTicks !== undefined) {
    return Math.max(sequentialStart, toSafeTicks(meta.StartTicks));
  }
  return sequentialStart;
}


function hashCanonicalString(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  let h3 = 0x9e3779b9;
  let h4 = 0x85ebca6b;
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (code + i), 0x85ebca6b) >>> 0;
    h3 = Math.imul(h3 ^ (code ^ (i * 31)), 0xc2b2ae35) >>> 0;
    h4 = Math.imul(h4 ^ ((code << 5) ^ i), 0x27d4eb2f) >>> 0;
  }
  return [h1, h2, h3, h4].map((n) => n.toString(16).padStart(8, '0')).join('');
}

/**
 * Computes a deterministic fingerprint over the active beat and narration-line timing inputs
 * of a video production. Used to determine whether an imported `VideoImportedTimingSnapshot`
 * is still valid or has been invalidated by timeline edits.
 */
export function ComputeVideoTimelineFingerprint(
  ticksPerSecond: number,
  targetDurationTicks: number,
  beatsById: Record<string, MediaBeatSpec>,
  lineMetaById: Record<string, MediaNarrationLineMeta>,
): string {
  const activeBeats = SortByOrderKey(
    Object.values(beatsById).filter((b) => b && isRecordActive(b.DeletedAt)),
    (a, b) => CompareOrderKeys(a.BeatID, b.BeatID),
  );
  const beatTuples = activeBeats.map((b) => [
    b.BeatID,
    b.OrderKey,
    b.DurationTicks,
    b.GapBeforeTicks ?? null,
    b.StartTicksOverride ?? null,
  ]);
  const activeLines = Object.values(lineMetaById)
    .filter((m) => m && isRecordActive(m.DeletedAt))
    .sort((a, b) => {
      const beatCmp = CompareOrderKeys(a.BeatID, b.BeatID);
      if (beatCmp !== 0) return beatCmp;
      const orderCmp = CompareOrderKeys(a.OrderKey, b.OrderKey);
      return orderCmp !== 0 ? orderCmp : CompareOrderKeys(a.LineID, b.LineID);
    });
  const lineTuples = activeLines.map((m) => [
    m.LineID,
    m.BeatID,
    m.OrderKey,
    m.OffsetInBeatTicks ?? null,
    m.StartTicks ?? null,
    m.DurationTicks ?? null,
    m.PauseBeforeTicks ?? null,
    m.PauseAfterTicks ?? null,
  ]);
  return hashCanonicalString(JSON.stringify([ticksPerSecond, targetDurationTicks, beatTuples, lineTuples]));
}

/**
 * Computes a deterministic fingerprint for a single audio cue's timing fields so untouched
 * imported cues preserve their exact imported timestamps while edited cues recompute cleanly.
 */
export function ComputeCueTimingFingerprint(
  track: Pick<MediaAudioTrackSpec, 'BeatID' | 'OffsetInBeatTicks' | 'StartTicks'>,
): string {
  return hashCanonicalString(
    JSON.stringify([track.BeatID ?? null, track.OffsetInBeatTicks ?? null, track.StartTicks ?? null]),
  );
}

/**
 * Computes a deterministic fingerprint for a music track's `BeatGridTicks` array so untouched
 * imported sub-millisecond beat grids export verbatim while edited beat grids recompute cleanly.
 */
export function ComputeBeatGridFingerprint(beatGridTicks: ReadonlyArray<number> | undefined): string {
  return hashCanonicalString(JSON.stringify(beatGridTicks ?? null));
}

/**
 * Returns the active `VideoImportedTimingSnapshot` for `spec` when `spec.MediaKind === "video"`
 * and its beat/line timing fingerprint still matches the snapshot; otherwise returns `undefined`.
 */
export function ResolveActiveImportedTiming(
  spec: MediaProjectSpec,
  ticksPerSecond?: number,
): VideoImportedTimingSnapshot | undefined {
  if (spec.MediaKind !== 'video') {
    return undefined;
  }
  const snapshot = spec.Video.ImportedTiming;
  if (!snapshot) {
    return undefined;
  }
  const resolvedTicksPerSecond =
    ticksPerSecond !== undefined
      ? ticksPerSecond
      : Number.isInteger(spec.TimebaseTicksPerSecond) && spec.TimebaseTicksPerSecond > 0
        ? spec.TimebaseTicksPerSecond
        : MEDIA_TICKS_PER_SECOND;
  const currentFingerprint = ComputeVideoTimelineFingerprint(
    resolvedTicksPerSecond,
    spec.Video.Brief.TargetDurationTicks,
    spec.Video.BeatsById,
    spec.Video.LineMetaById,
  );
  return currentFingerprint === snapshot.TimelineFingerprint ? snapshot : undefined;
}

function computeLinesForBeat(
  beatStartTicks: number,
  beatLines: ReadonlyArray<MediaNarrationLineMeta>,
  narrationLinesById: Record<string, string>,
  ticksPerSecond: number,
  preservedLineStarts?: Record<string, number>,
): { Entries: MediaTimelineLineEntry[]; EndCursorTicks: number } {
  const entries: MediaTimelineLineEntry[] = [];
  let cursorTicks = beatStartTicks;

  for (const meta of beatLines) {
    const durationTicks = toSafeTicks(meta.DurationTicks);
    const pauseAfter = toSafeTicks(meta.PauseAfterTicks);
    const preservedStart = preservedLineStarts?.[meta.LineID];
    const startTicks =
      preservedStart !== undefined && Number.isFinite(preservedStart) && preservedStart >= 0
        ? toSafeTicks(preservedStart)
        : resolveLineStartTicks(beatStartTicks, cursorTicks, meta);
    const endTicks = startTicks + durationTicks;
    cursorTicks = endTicks + pauseAfter;

    entries.push({
      LineID: meta.LineID,
      BeatID: meta.BeatID,
      OrderKey: meta.OrderKey,
      StartTicks: startTicks,
      EndTicks: endTicks,
      DurationTicks: durationTicks,
      StartSeconds: ticksToSeconds(startTicks, ticksPerSecond),
      EndSeconds: ticksToSeconds(endTicks, ticksPerSecond),
      DurationSeconds: ticksToSeconds(durationTicks, ticksPerSecond),
      Text: narrationLinesById[meta.LineID] ?? '',
    });
  }

  return { Entries: entries, EndCursorTicks: cursorTicks };
}

function computeAudioTracksForTimeline(
  audioTracksById: Record<string, MediaAudioTrackSpec>,
  rawBeatsById: Record<string, MediaBeatSpec>,
  beatsById: Record<string, MediaTimelineBeatEntry>,
  ticksPerSecond: number,
  preservedTiming?: VideoImportedTimingSnapshot,
): { Tracks: MediaTimelineAudioTrackEntry[]; TracksById: Record<string, MediaTimelineAudioTrackEntry> } {
  const activeTracks = SortByOrderKey(
    Object.values(audioTracksById).filter((track) => track && isRecordActive(track.DeletedAt)),
    (a, b) => CompareOrderKeys(a.TrackID, b.TrackID),
  );
  const tracks: MediaTimelineAudioTrackEntry[] = [];
  const tracksById: Record<string, MediaTimelineAudioTrackEntry> = {};

  for (const track of activeTracks) {
    let startTicks: number;
    const savedCue = preservedTiming?.CueTimestampsByTrackId?.[track.TrackID];
    if (track.BeatID !== undefined) {
      const rawBeat = rawBeatsById[track.BeatID];
      if (rawBeat && !isRecordActive(rawBeat.DeletedAt)) {
        // Owning beat was soft-deleted; omit beat-bound cue from active timeline
        continue;
      }
      if (savedCue && savedCue.InputFingerprint === ComputeCueTimingFingerprint(track)) {
        startTicks = toSafeTicks(savedCue.TimestampTicks);
      } else {
        const beatEntry = beatsById[track.BeatID];
        if (beatEntry && track.OffsetInBeatTicks !== undefined) {
          const clampedOffset = Math.min(toSafeTicks(track.OffsetInBeatTicks), beatEntry.DurationTicks);
          startTicks = beatEntry.StartTicks + clampedOffset;
        } else if (beatEntry && track.StartTicks === undefined) {
          startTicks = beatEntry.StartTicks;
        } else {
          startTicks = toSafeTicks(track.StartTicks ?? track.OffsetInBeatTicks);
        }
      }
    } else if (savedCue && savedCue.InputFingerprint === ComputeCueTimingFingerprint(track)) {
      startTicks = toSafeTicks(savedCue.TimestampTicks);
    } else {
      startTicks = toSafeTicks(track.StartTicks);
    }

    const durationTicks = track.DurationTicks !== undefined ? toSafeTicks(track.DurationTicks) : undefined;
    const endTicks = startTicks + (durationTicks ?? 0);
    const entry: MediaTimelineAudioTrackEntry = {
      TrackID: track.TrackID,
      OrderKey: track.OrderKey,
      Kind: track.Kind,
      ...(track.Label !== undefined ? { Label: track.Label } : {}),
      ...(track.CueKind !== undefined ? { CueKind: track.CueKind } : {}),
      ...(track.BeatID !== undefined ? { BeatID: track.BeatID } : {}),
      StartTicks: startTicks,
      EndTicks: endTicks,
      ...(durationTicks !== undefined ? { DurationTicks: durationTicks } : {}),
      StartSeconds: ticksToSeconds(startTicks, ticksPerSecond),
      EndSeconds: ticksToSeconds(endTicks, ticksPerSecond),
      ...(durationTicks !== undefined ? { DurationSeconds: ticksToSeconds(durationTicks, ticksPerSecond) } : {}),
    };
    tracks.push(entry);
    tracksById[track.TrackID] = entry;
  }

  return { Tracks: tracks, TracksById: tracksById };
}

/**
 * Deterministically computes the derived master timeline (in both integer ticks and seconds)
 * for a `MediaProjectSpec`. Serves as the single shared calculation for the Studio timeline,
 * `TimelineRange` comment anchor recomputation, and `VideoGenerationSpec` export.
 *
 * - Soft-deleted (`DeletedAt != null`) beats and lines are excluded.
 * - Beats are ordered by `OrderKey` (with `BeatID` tie-breaking).
 * - Beat 0 always starts at `0` ticks; subsequent beats honor relative `GapBeforeTicks` or
 *   monotonically clamped `StartTicksOverride` (`>= previousEndTicks`).
 * - Narration lines are grouped by `BeatID`, ordered by `OrderKey` (with `LineID` tie-breaking),
 *   and honor explicit `OffsetInBeatTicks` (beat-relative) or `StartTicks`.
 * - Each beat's effective duration is `max(beat.DurationTicks, computedLineSpanTicks)`.
 * - Reordering any beat cleanly shifts all downstream beats and line timecodes.
 */
export function ComputeMediaMasterTimeline(spec: MediaProjectSpec): MediaMasterTimeline {
  const ticksPerSecond =
    Number.isInteger(spec.TimebaseTicksPerSecond) && spec.TimebaseTicksPerSecond > 0
      ? spec.TimebaseTicksPerSecond
      : MEDIA_TICKS_PER_SECOND;

  const collections = extractTimelineCollections(spec);
  if (!collections) {
    return {
      TicksPerSecond: ticksPerSecond,
      TotalDurationTicks: 0,
      TotalDurationSeconds: 0,
      Beats: [],
      Lines: [],
      Tracks: [],
      BeatsById: {},
      LinesById: {},
      TracksById: {},
    };
  }

  const activeBeats = SortByOrderKey(
    Object.values(collections.BeatsById).filter((beat) => beat && isRecordActive(beat.DeletedAt)),
    (a, b) => CompareOrderKeys(a.BeatID, b.BeatID),
  );
  const linesByBeat = groupActiveLinesByBeat(collections.LineMetaById);

  const beats: MediaTimelineBeatEntry[] = [];
  const lines: MediaTimelineLineEntry[] = [];
  const beatsById: Record<string, MediaTimelineBeatEntry> = {};
  const linesById: Record<string, MediaTimelineLineEntry> = {};

  const preservedTiming = ResolveActiveImportedTiming(spec, ticksPerSecond);
  let cursorTicks = 0;
  for (let idx = 0; idx < activeBeats.length; idx++) {
    const beat = activeBeats[idx];
    const preservedSpan = preservedTiming?.BeatSpansById[beat.BeatID];
    const beatStartTicks = preservedSpan
      ? toSafeTicks(preservedSpan.StartTicks)
      : resolveBeatStartTicks(beat, idx, cursorTicks);
    const beatLines = linesByBeat.get(beat.BeatID) ?? [];
    const { Entries: computedLines, EndCursorTicks } = computeLinesForBeat(
      beatStartTicks,
      beatLines,
      collections.NarrationLinesById,
      ticksPerSecond,
      preservedTiming?.LineStartTicksById,
    );

    const nominalTicks = toSafeTicks(beat.DurationTicks);
    const narrationSpanTicks = EndCursorTicks - beatStartTicks;
    const effectiveDurationTicks = preservedSpan
      ? Math.max(0, toSafeTicks(preservedSpan.EndTicks) - beatStartTicks)
      : Math.max(nominalTicks, narrationSpanTicks);
    const beatEndTicks = preservedSpan
      ? toSafeTicks(preservedSpan.EndTicks)
      : beatStartTicks + effectiveDurationTicks;

    const beatEntry: MediaTimelineBeatEntry = {
      BeatID: beat.BeatID,
      Index: idx,
      OrderKey: beat.OrderKey,
      Label: beat.Label,
      StartTicks: beatStartTicks,
      EndTicks: beatEndTicks,
      DurationTicks: effectiveDurationTicks,
      StartSeconds: ticksToSeconds(beatStartTicks, ticksPerSecond),
      EndSeconds: ticksToSeconds(beatEndTicks, ticksPerSecond),
      DurationSeconds: ticksToSeconds(effectiveDurationTicks, ticksPerSecond),
      LineIDs: computedLines.map((l) => l.LineID),
    };

    beats.push(beatEntry);
    beatsById[beat.BeatID] = beatEntry;

    for (const lineEntry of computedLines) {
      lines.push(lineEntry);
      linesById[lineEntry.LineID] = lineEntry;
    }

    cursorTicks = beatEndTicks;
  }

  const { Tracks: tracks, TracksById: tracksById } = computeAudioTracksForTimeline(
    collections.AudioTracksById,
    collections.BeatsById,
    beatsById,
    ticksPerSecond,
    preservedTiming,
  );

  const totalDurationTicks =
    preservedTiming !== undefined ? toSafeTicks(preservedTiming.FilmDurationTicks) : cursorTicks;

  return {
    TicksPerSecond: ticksPerSecond,
    TotalDurationTicks: totalDurationTicks,
    TotalDurationSeconds: ticksToSeconds(totalDurationTicks, ticksPerSecond),
    Beats: beats,
    Lines: lines,
    Tracks: tracks,
    BeatsById: beatsById,
    LinesById: linesById,
    TracksById: tracksById,
  };
}

/**
 * Returns the maximum duration in integer ticks across active beats (`timeline.TotalDurationTicks`)
 * and all active audio tracks (`track.EndTicks`) — including music, SFX, ambience, and voice-bed
 * tracks — so Audio Production duration-cap checks cannot be bypassed by long tracks.
 */
export function ComputeAudioEffectiveDurationTicks(timeline: MediaMasterTimeline): number {
  let maxTicks = timeline.TotalDurationTicks;
  for (const track of timeline.Tracks) {
    if (track.EndTicks > maxTicks) {
      maxTicks = track.EndTicks;
    }
  }
  return maxTicks;
}

/** Options controlling how {@link ReorderMediaBeat} updates beat order and gap/override fields. */
export interface ReorderMediaBeatOptions extends OrderKeyGenerationOptions {
  /** Retain `GapBeforeTicks` after moving the beat (defaults to `false`, clearing stale inter-beat gaps). */
  PreserveGapBefore?: boolean;
}

/**
 * Reorders `beat` between optional neighbor `OrderKey`s, clearing any stale `StartTicksOverride`
 * (and `GapBeforeTicks` unless `PreserveGapBefore` is `true`) so reordered timelines remain clean
 * and start at zero.
 */
export function ReorderMediaBeat(
  beat: MediaBeatSpec,
  beforeOrderKey?: string | null,
  afterOrderKey?: string | null,
  options?: ReorderMediaBeatOptions,
): MediaBeatSpec {
  const { StartTicksOverride: _clearedOverride, GapBeforeTicks: existingGap, ...rest } = beat;
  return {
    ...rest,
    ...(options?.PreserveGapBefore && existingGap !== undefined ? { GapBeforeTicks: existingGap } : {}),
    OrderKey: GenerateOrderKeyBetween(beforeOrderKey, afterOrderKey, options),
  };
}

/**
 * Reassigns a narration line to `targetBeatId` with a fresh `OrderKey` between optional neighbor
 * keys without modifying or copying the line's text entry in `NarrationLinesById`.
 *
 * When two existing neighbors share an equal `OrderKey`, resolve the target key first via
 * {@link RebalanceOrderKeysForInsert}.
 */
export function ReassignNarrationLineBeat(
  lineMeta: MediaNarrationLineMeta,
  targetBeatId: string,
  beforeOrderKey?: string | null,
  afterOrderKey?: string | null,
  options?: OrderKeyGenerationOptions,
): MediaNarrationLineMeta {
  const orderKey = GenerateOrderKeyBetween(beforeOrderKey, afterOrderKey, options);
  if (targetBeatId !== lineMeta.BeatID) {
    const { OffsetInBeatTicks: _clearedOffset, StartTicks: _clearedStart, ...rest } = lineMeta;
    return {
      ...rest,
      BeatID: targetBeatId,
      OrderKey: orderKey,
    };
  }
  return {
    ...lineMeta,
    BeatID: targetBeatId,
    OrderKey: orderKey,
  };
}
