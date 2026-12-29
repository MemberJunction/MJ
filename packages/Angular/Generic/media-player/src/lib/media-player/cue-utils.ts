import { MediaTranscriptCue } from '../media-player.types';

/**
 * Pure computation of the active transcript cue for a given playback position.
 *
 * A cue is active when `currentMs` falls within `[StartMs, end)` where `end` is:
 *  - the cue's own `EndMs` when present, OR
 *  - the next cue's `StartMs` (the cue runs until the next one begins), OR
 *  - `+Infinity` for the final cue with no `EndMs` (runs to the end of the media).
 *
 * Cues are assumed to be in chronological order by `StartMs`. When more than one
 * cue qualifies (overlapping ranges), the LAST qualifying cue wins, which matches
 * the "most recently started" intuition for transcripts.
 *
 * @param currentMs current playback position in milliseconds
 * @param cues the ordered transcript cues
 * @returns the index of the active cue, or -1 if none is active (e.g. before the first cue)
 */
export function ComputeActiveCueIndex(currentMs: number, cues: MediaTranscriptCue[] | null | undefined): number {
  if (!cues || cues.length === 0) {
    return -1;
  }

  let activeIndex = -1;
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];
    const start = cue.StartMs;
    const end = ResolveCueEndMs(cues, i);
    if (currentMs >= start && currentMs < end) {
      activeIndex = i; // last qualifying wins
    }
  }
  return activeIndex;
}

/** @deprecated Use {@link ComputeActiveCueIndex}. */
export function computeActiveCueIndex(currentMs: number, cues: MediaTranscriptCue[] | null | undefined): number {
  return ComputeActiveCueIndex(currentMs, cues);
}

/**
 * Resolves the effective end time (exclusive) of the cue at `index`.
 * Uses the cue's own `EndMs`, else the next cue's `StartMs`, else `+Infinity`.
 */
export function ResolveCueEndMs(cues: MediaTranscriptCue[], index: number): number {
  const cue = cues[index];
  if (cue.EndMs != null) {
    return cue.EndMs;
  }
  const next = cues[index + 1];
  if (next) {
    return next.StartMs;
  }
  return Number.POSITIVE_INFINITY;
}

/** @deprecated Use {@link ResolveCueEndMs}. */
export function resolveCueEndMs(cues: MediaTranscriptCue[], index: number): number {
  return ResolveCueEndMs(cues, index);
}

const VTT_TIMECODE_PATTERN =
  /^(?:(\d{1,3}):)?(\d{2}):(\d{2})[.,](\d{1,3})\s*-->\s*(?:(\d{1,3}):)?(\d{2}):(\d{2})[.,](\d{1,3})/;

const VTT_VOICE_TAG_PATTERN = /^<v(?:\.[^>\s]+)*\s+([^>]+)>([\s\S]*)$/i;

function parseVttTimestampMs(
  hoursStr: string | undefined,
  minsStr: string,
  secsStr: string,
  msStr: string,
): number {
  const hours = hoursStr ? Number.parseInt(hoursStr, 10) : 0;
  const mins = Number.parseInt(minsStr, 10);
  const secs = Number.parseInt(secsStr, 10);
  const paddedMs = msStr.padEnd(3, '0').slice(0, 3);
  const ms = Number.parseInt(paddedMs, 10);
  return ((hours * 60 + mins) * 60 + secs) * 1000 + ms;
}

function stripVttInlineMarkup(raw: string): string {
  return raw.replace(/<\/?[a-z][^>]*>/gi, '').replace(/\s+/g, ' ').trim();
}

/**
 * Parses a WebVTT (`captions.vtt`) document into ordered {@link MediaTranscriptCue} entries
 * suitable for binding to `<mj-media-player [Transcript]>`.
 *
 * Supports optional `WEBVTT` headers, `NOTE` / `STYLE` / `REGION` blocks, optional cue IDs,
 * both `HH:MM:SS.mmm` and `MM:SS.mmm` timestamps, and `<v Speaker>text</v>` voice spans.
 */
export function ParseWebVttToCues(vttText: string | null | undefined): MediaTranscriptCue[] {
  if (!vttText || typeof vttText !== 'string') {
    return [];
  }
  const normalized = vttText.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const blocks = normalized.split(/\n{2,}/);
  const cues: MediaTranscriptCue[] = [];

  for (const rawBlock of blocks) {
    const lines = rawBlock
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    if (lines.length === 0) {
      continue;
    }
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
    if (!match) {
      continue;
    }

    const startMs = parseVttTimestampMs(match[1], match[2], match[3], match[4]);
    const endMs = parseVttTimestampMs(match[5], match[6], match[7], match[8]);
    const bodyRaw = lines.slice(timeLineIdx + 1).join(' ').trim();
    if (!bodyRaw) {
      continue;
    }

    let speakerLabel: string | undefined;
    let textBody = bodyRaw;
    const voiceMatch = VTT_VOICE_TAG_PATTERN.exec(bodyRaw);
    if (voiceMatch) {
      speakerLabel = voiceMatch[1].trim() || undefined;
      textBody = voiceMatch[2];
    }
    const cleanedText = stripVttInlineMarkup(textBody);
    if (!cleanedText) {
      continue;
    }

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
