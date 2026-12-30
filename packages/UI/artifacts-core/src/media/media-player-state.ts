/**
 * Pure L0 state machine, cue lookup, WebVTT parser, waveform peak downsampling,
 * and transcript visibility rules for MemberJunction Media Player.
 *
 * Strictly zero DOM, Angular, React, or MemberJunction runtime dependencies.
 */

import type {
  MediaPlaybackState,
  MediaStateContext,
  MediaStateEvent,
  MediaTranscriptCue,
  WaveformAggregation,
} from './media-player-types.js';

/** HTMLMediaElement.HAVE_FUTURE_DATA (readyState >= 3). */
const HAVE_FUTURE_DATA = 3; // W3C HTMLMediaElement.HAVE_FUTURE_DATA numeric constant

/** Default number of waveform bars rendered across the audio scrubber track. */
export const DEFAULT_WAVEFORM_BARS = 80; // Balances crisp visual resolution with compact DOM node count

/** Default playback speed presets exposed in the player rate menu. */
export const DEFAULT_PLAYBACK_RATES: readonly number[] = [0.5, 1, 1.25, 1.5, 2];

/** Default skip increment in seconds for jump-back / jump-forward buttons. */
export const DEFAULT_SKIP_SECONDS = 30; // Standard podcast/video quick-skip interval in seconds

/** Palette of semantic CSS color expressions for deterministic speaker badges. */
const SPEAKER_PALETTE: readonly string[] = [
  'var(--mj-brand-primary)',
  'var(--mj-status-success)',
  'var(--mj-status-warning)',
  'var(--mj-status-info)',
  'var(--mj-text-violet)',
  'var(--mj-status-error)',
];

const VTT_TIMECODE_PATTERN =
  /^(?:(\d{1,2}):)?(\d{2}):(\d{2})[.,](\d{3})\s*-->\s*(?:(\d{1,2}):)?(\d{2}):(\d{2})[.,](\d{3})(?:\s.*)?$/;
const VTT_ENTITY_MAP: Readonly<Record<string, string>> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&nbsp;': ' ',
};
const VTT_ENTITY_PATTERN = /&(amp|lt|gt|nbsp);/g;

/**
 * Linear-time WebVTT leading voice-span parser (`<v.class Speaker>text</v>`).
 * Avoids nested-quantifier regex backtracking on malformed `<v.` payloads.
 */
function parseLeadingVttVoiceTag(bodyRaw: string): { speakerLabel?: string; textBody: string } | null {
  if (bodyRaw.length < 4 || bodyRaw[0] !== '<') return null;
  const tagChar = bodyRaw[1];
  if (tagChar !== 'v' && tagChar !== 'V') return null;

  const closeBracketIdx = bodyRaw.indexOf('>');
  if (closeBracketIdx === -1) return null;

  // After "<v", optional ".class" tokens precede whitespace + speaker name.
  let cursor = 2;
  while (cursor < closeBracketIdx && bodyRaw[cursor] === '.') {
    cursor++;
    const tokenStart = cursor;
    while (cursor < closeBracketIdx && !/\s/.test(bodyRaw[cursor]) && bodyRaw[cursor] !== '.') {
      cursor++;
    }
    if (cursor === tokenStart) return null;
  }

  // Must have at least one whitespace character separating tag/classes from speaker annotation.
  const wsStart = cursor;
  while (cursor < closeBracketIdx && /\s/.test(bodyRaw[cursor])) {
    cursor++;
  }
  if (cursor === wsStart || cursor >= closeBracketIdx) return null;

  const speakerLabel = bodyRaw.slice(cursor, closeBracketIdx).trim() || undefined;
  let textBody = bodyRaw.slice(closeBracketIdx + 1);
  if (textBody.length >= 4 && textBody.slice(-4).toLowerCase() === '</v>') {
    textBody = textBody.slice(0, -4);
  }
  return { speakerLabel, textBody };
}

/**
 * Pure transition function for {@link MediaPlaybackState} given a native media event
 * and element snapshot.
 */
export function NextPlaybackState(
  event: MediaStateEvent,
  current: MediaPlaybackState,
  ctx: MediaStateContext,
): MediaPlaybackState {
  switch (event) {
    case 'error':
      return 'error';
    case 'emptied':
    case 'loadstart':
      return 'loading';
    case 'loadedmetadata':
      return current === 'idle' || current === 'loading' ? 'loading' : current;
    case 'canplay':
    case 'canplaythrough':
      return ctx.IsPlaying ? 'playing' : 'ready';
    case 'waiting':
    case 'seeking':
      return 'buffering';
    case 'seeked':
      return ctx.ReadyState >= HAVE_FUTURE_DATA
        ? (ctx.IsPlaying ? 'playing' : 'ready')
        : 'buffering';
    case 'playing':
      return 'playing';
    case 'play':
      return current === 'loading' || current === 'buffering' ? current : 'playing';
    case 'pause':
      return ctx.Ended ? 'ended' : 'paused';
    case 'ended':
      return 'ended';
    case 'stalled':
    case 'suspend':
      return ctx.IsPlaying && !ctx.Ended ? 'buffering' : current;
    default:
      return current;
  }
}

/**
 * Binary-searches a `StartMs`-ascending transcript cue array for the cue active at `timeMs`.
 * Returns `-1` when no cue covers `timeMs`.
 */
export function FindActiveCueIndex(cues: readonly MediaTranscriptCue[], timeMs: number): number {
  const count = cues.length;
  if (count === 0 || !Number.isFinite(timeMs) || timeMs < cues[0].StartMs) {
    return -1;
  }

  let lo = 0;
  let hi = count - 1;
  let candidate = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (cues[mid].StartMs <= timeMs) {
      candidate = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  if (candidate === -1) return -1;
  const cue = cues[candidate];
  const effectiveEnd =
    cue.EndMs !== undefined
      ? cue.EndMs
      : candidate + 1 < count
        ? cues[candidate + 1].StartMs
        : Number.POSITIVE_INFINITY;
  return timeMs < effectiveEnd ? candidate : -1;
}

/**
 * Formats a millisecond timestamp as `m:ss` (under one hour) or `h:mm:ss` (one hour or more).
 */
export function FormatTimeMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0:00';
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const secStr = seconds < 10 ? `0${seconds}` : `${seconds}`;
  if (hours > 0) {
    const minStr = minutes < 10 ? `0${minutes}` : `${minutes}`;
    return `${hours}:${minStr}:${secStr}`;
  }
  return `${minutes}:${secStr}`;
}

/** Maps a speaker label deterministically to a semantic MJ design token color. */
export function SpeakerColor(speaker: string | undefined): string {
  if (!speaker) return SPEAKER_PALETTE[0];
  let hash = 0;
  for (let i = 0; i < speaker.length; i++) {
    hash = (hash * 31 + speaker.charCodeAt(i)) | 0;
  }
  return SPEAKER_PALETTE[Math.abs(hash) % SPEAKER_PALETTE.length];
}

function parseVttTimestampMs(
  hoursStr: string | undefined,
  minutesStr: string,
  secondsStr: string,
  msStr: string,
): number {
  const hours = hoursStr ? parseInt(hoursStr, 10) : 0;
  const minutes = parseInt(minutesStr, 10);
  const seconds = parseInt(secondsStr, 10);
  const millis = parseInt(msStr, 10);
  return ((hours * 60 + minutes) * 60 + seconds) * 1000 + millis;
}

function stripAngleBracketTags(input: string): string {
  let out = '';
  let depth = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === '<') {
      depth++;
    } else if (ch === '>') {
      if (depth > 0) depth--;
    } else if (depth === 0) {
      out += ch;
    }
  }
  return out;
}

function stripVttInlineMarkup(text: string): string {
  return stripAngleBracketTags(text)
    .replace(VTT_ENTITY_PATTERN, (entity) => VTT_ENTITY_MAP[entity] ?? entity)
    .replace(/\s+/g, ' ')
    .trim();
}

/** Parses WebVTT caption text into sorted {@link MediaTranscriptCue} entries. */
export function ParseWebVtt(vttText: string | null | undefined): MediaTranscriptCue[] {
  if (!vttText || typeof vttText !== 'string') return [];
  const normalized = vttText.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const blocks = normalized.split(/\n{2,}/);
  const cues: MediaTranscriptCue[] = [];

  for (const rawBlock of blocks) {
    const lines = rawBlock
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    if (lines.length === 0) continue;

    const firstUpper = lines[0].toUpperCase();
    if (
      firstUpper.startsWith('WEBVTT') ||
      firstUpper.startsWith('NOTE') ||
      firstUpper.startsWith('STYLE') ||
      firstUpper.startsWith('REGION')
    ) {
      continue;
    }

    let cueId: string | null = null;
    let timeLineIdx = 0;
    let match = VTT_TIMECODE_PATTERN.exec(lines[0]);
    if (!match && lines.length >= 2) {
      cueId = lines[0];
      timeLineIdx = 1;
      match = VTT_TIMECODE_PATTERN.exec(lines[1]);
    }
    if (!match) continue;

    const startMs = parseVttTimestampMs(match[1], match[2], match[3], match[4]);
    const endMs = parseVttTimestampMs(match[5], match[6], match[7], match[8]);
    const bodyRaw = lines.slice(timeLineIdx + 1).join(' ').trim();
    if (!bodyRaw) continue;

    let speakerLabel: string | undefined;
    let textBody = bodyRaw;
    const voiceMatch = parseLeadingVttVoiceTag(bodyRaw);
    if (voiceMatch) {
      speakerLabel = voiceMatch.speakerLabel;
      textBody = voiceMatch.textBody;
    }
    const cleanedText = stripVttInlineMarkup(textBody);
    if (!cleanedText) continue;

    cues.push({
      Id: cueId || `vtt-cue-${cues.length + 1}`,
      StartMs: startMs,
      ...(endMs > startMs ? { EndMs: endMs } : {}),
      ...(speakerLabel ? { SpeakerLabel: speakerLabel } : {}),
      Text: cleanedText,
    });
  }

  return cues.sort((a, b) => a.StartMs - b.StartMs);
}

/** Clamps a numeric amplitude to `[0, 1]`. */
export function Clamp01(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

/** Normalizes non-negative amplitudes to `[0, 1]` without dividing by zero on silence. */
export function NormalizePeaks(values: readonly number[]): number[] {
  let max = 0;
  for (const v of values) {
    const abs = Math.abs(v);
    if (abs > max) max = abs;
  }
  if (max <= 0 || !Number.isFinite(max)) {
    return values.map((v) => Clamp01(v));
  }
  return values.map((v) => Clamp01(Math.abs(v) / max));
}

function reduceWaveformBucket(
  samples: Float32Array | readonly number[],
  start: number,
  end: number,
  aggregation: WaveformAggregation,
): number {
  if (end <= start) return 0;
  if (aggregation === 'rms') {
    let sumSquares = 0;
    for (let i = start; i < end; i++) {
      const v = samples[i];
      sumSquares += v * v;
    }
    return Math.sqrt(sumSquares / (end - start));
  }
  let peak = 0;
  for (let i = start; i < end; i++) {
    const abs = Math.abs(samples[i]);
    if (abs > peak) peak = abs;
  }
  return peak;
}

/** Downsamples mono PCM samples into `barCount` normalized `[0, 1]` waveform peaks. */
export function DownsamplePeaks(
  samples: Float32Array | readonly number[] | null | undefined,
  barCount: number = DEFAULT_WAVEFORM_BARS,
  aggregation: WaveformAggregation = 'max-abs',
): number[] {
  const bars = Math.max(1, Math.floor(barCount));
  const length = samples ? samples.length : 0;
  if (length === 0) return new Array<number>(bars).fill(0);

  const raw = new Array<number>(bars).fill(0);
  const bucketSize = length / bars;
  for (let b = 0; b < bars; b++) {
    const start = Math.floor(b * bucketSize);
    const end = b === bars - 1 ? length : Math.floor((b + 1) * bucketSize);
    raw[b] = reduceWaveformBucket(samples as Float32Array | readonly number[], start, end, aggregation);
  }
  return NormalizePeaks(raw);
}

interface PeaksJsonPayload {
  peaks?: unknown;
  Peaks?: unknown;
  data?: unknown;
}

/** Parses a `peaks.json` sidecar (array or `{ peaks | Peaks | data }`) into normalized `[0, 1]` values. */
export function ParseWaveformPeaksJson(raw: string | unknown): number[] | null {
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }

  let candidate: unknown = null;
  if (Array.isArray(parsed)) {
    candidate = parsed;
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as PeaksJsonPayload;
    candidate = obj.peaks ?? obj.Peaks ?? obj.data ?? null;
  }

  if (!Array.isArray(candidate) || candidate.length === 0) return null;

  const numeric: number[] = [];
  for (const item of candidate) {
    if (typeof item === 'number' && Number.isFinite(item)) {
      numeric.push(Math.abs(item));
    }
  }
  return numeric.length > 0 ? NormalizePeaks(numeric) : null;
}

/** Resolves whether the transcript panel should render. */
export function ResolveTranscriptVisible(
  hasTranscript: boolean,
  showTranscript: boolean,
  userVisible: boolean,
): boolean {
  return hasTranscript && showTranscript && userVisible;
}

/** Resolves whether the show/hide transcript toggle button should render. */
export function ResolveTranscriptToggleVisible(
  hasTranscript: boolean,
  showTranscript: boolean,
  showToggle: boolean,
): boolean {
  return hasTranscript && showTranscript && showToggle;
}

/** Formats the accessible status chip label for a {@link MediaPlaybackState}. */
export function FormatMediaStatusLabel(state: MediaPlaybackState): string {
  switch (state) {
    case 'loading':
      return 'Loading…';
    case 'buffering':
      return 'Buffering…';
    case 'ready':
      return 'Ready';
    case 'playing':
      return 'Playing';
    case 'paused':
      return 'Paused';
    case 'ended':
      return 'Ended';
    case 'error':
      return 'Playback error';
    default:
      return '';
  }
}

/** Clamps a target time in milliseconds against `[0, durationMs]` when duration is known. */
export function ClampTimeMs(targetMs: number, durationMs: number): number {
  if (!Number.isFinite(targetMs) || targetMs <= 0) return 0;
  if (Number.isFinite(durationMs) && durationMs > 0) {
    return Math.min(targetMs, durationMs);
  }
  return targetMs;
}

/** Computes a `[0, 1]` scrub fraction for `(currentTimeMs, durationMs)`. */
export function ComputeScrubFraction(currentTimeMs: number, durationMs: number): number {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return 0;
  return Clamp01(currentTimeMs / durationMs);
}
