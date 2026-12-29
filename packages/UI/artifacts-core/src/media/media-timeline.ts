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
  type MediaBeatSpec,
  type MediaNarrationLineMeta,
  type MediaProjectSpec,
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

/** Complete derived master timeline calculated deterministically from active beats and lines. */
export interface MediaMasterTimeline {
  TicksPerSecond: number;
  TotalDurationTicks: number;
  TotalDurationSeconds: number;
  Beats: MediaTimelineBeatEntry[];
  Lines: MediaTimelineLineEntry[];
  BeatsById: Record<string, MediaTimelineBeatEntry>;
  LinesById: Record<string, MediaTimelineLineEntry>;
}

/** Internal extraction of timeline maps from an Audio or Video MediaProjectSpec. */
interface TimelineCollections {
  BeatsById: Record<string, MediaBeatSpec>;
  NarrationLinesById: Record<string, string>;
  LineMetaById: Record<string, MediaNarrationLineMeta>;
}

function extractTimelineCollections(spec: MediaProjectSpec): TimelineCollections | null {
  if (spec.MediaKind === 'audio') {
    return {
      BeatsById: spec.Audio.BeatsById,
      NarrationLinesById: spec.Audio.NarrationLinesById,
      LineMetaById: spec.Audio.LineMetaById,
    };
  }
  if (spec.MediaKind === 'video') {
    return {
      BeatsById: spec.Video.BeatsById,
      NarrationLinesById: spec.Video.NarrationLinesById,
      LineMetaById: spec.Video.LineMetaById,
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

function computeLinesForBeat(
  beatStartTicks: number,
  beatLines: ReadonlyArray<MediaNarrationLineMeta>,
  narrationLinesById: Record<string, string>,
  ticksPerSecond: number,
): { Entries: MediaTimelineLineEntry[]; EndCursorTicks: number } {
  const entries: MediaTimelineLineEntry[] = [];
  let cursorTicks = beatStartTicks;

  for (const meta of beatLines) {
    const durationTicks = toSafeTicks(meta.DurationTicks);
    const pauseAfter = toSafeTicks(meta.PauseAfterTicks);
    const startTicks = resolveLineStartTicks(beatStartTicks, cursorTicks, meta);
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
      BeatsById: {},
      LinesById: {},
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

  let cursorTicks = 0;
  for (let idx = 0; idx < activeBeats.length; idx++) {
    const beat = activeBeats[idx];
    const beatStartTicks = resolveBeatStartTicks(beat, idx, cursorTicks);
    const beatLines = linesByBeat.get(beat.BeatID) ?? [];
    const { Entries: computedLines, EndCursorTicks } = computeLinesForBeat(
      beatStartTicks,
      beatLines,
      collections.NarrationLinesById,
      ticksPerSecond,
    );

    const nominalTicks = toSafeTicks(beat.DurationTicks);
    const narrationSpanTicks = EndCursorTicks - beatStartTicks;
    const effectiveDurationTicks = Math.max(nominalTicks, narrationSpanTicks);
    const beatEndTicks = beatStartTicks + effectiveDurationTicks;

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

  return {
    TicksPerSecond: ticksPerSecond,
    TotalDurationTicks: cursorTicks,
    TotalDurationSeconds: ticksToSeconds(cursorTicks, ticksPerSecond),
    Beats: beats,
    Lines: lines,
    BeatsById: beatsById,
    LinesById: linesById,
  };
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
  return {
    ...lineMeta,
    BeatID: targetBeatId,
    OrderKey: GenerateOrderKeyBetween(beforeOrderKey, afterOrderKey, options),
  };
}
