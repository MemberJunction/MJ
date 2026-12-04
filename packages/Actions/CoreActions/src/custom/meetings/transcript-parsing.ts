/**
 * Pure, server- and browser-safe transcript parsing and normalization utilities
 * for WebVTT (Zoom, Microsoft Teams), SRT, Google Meet REST API v2 transcript entries,
 * JSON segment arrays, and plain-text transcripts.
 */

export type TranscriptFormat = 'vtt' | 'srt' | 'text' | 'json';

export interface ParsedTranscriptTurn {
    Speaker: string | null;
    Text: string;
}

export interface ParsedTranscriptSegment {
    /** Zero-based monotonic ordering within the transcript run. */
    Sequence: number;
    /** Start offset in milliseconds from the beginning of the recording (>= 0). */
    StartMs: number;
    /** End offset in milliseconds from the beginning of the recording (>= StartMs). */
    EndMs: number;
    /** Human-readable speaker label when provided by the source. */
    Speaker: string | null;
    /** Stable normalized machine speaker key (e.g. `SPEAKER_1`). */
    SpeakerKey: string | null;
    /** Transcribed utterance text. */
    Text: string;
}

export interface ParsedTranscript {
    PlainText: string;
    Speakers: string[];
    Turns: ParsedTranscriptTurn[];
    Segments: ParsedTranscriptSegment[];
    Format: Exclude<TranscriptFormat, 'json'>;
    DurationMs: number | null;
    WordCount: number;
}

export interface GoogleMeetTranscriptEntryInput {
    name?: string | null;
    participant?: string | null;
    text?: string | null;
    languageCode?: string | null;
    startOffset?: string | null;
    endOffset?: string | null;
    startTime?: string | null;
    endTime?: string | null;
}

interface JsonTranscriptSegment {
    speaker?: string | null;
    speaker_name?: string | null;
    speakerLabel?: string | null;
    name?: string | null;
    text?: string | null;
    content?: string | null;
    startMs?: number | null;
    endMs?: number | null;
    start_ms?: number | null;
    end_ms?: number | null;
    startTimeMs?: number | null;
    endTimeMs?: number | null;
    start?: number | null;
    end?: number | null;
}

interface JsonTranscriptPayload {
    transcript?: string | null;
    text?: string | null;
    segments?: JsonTranscriptSegment[] | null;
    utterances?: JsonTranscriptSegment[] | null;
    entries?: GoogleMeetTranscriptEntryInput[] | null;
}

const VTT_TIMESTAMP_RANGE =
    /^\s*(?:(\d{1,3}):)?(\d{2}):(\d{2})\.(\d{3})\s*-->\s*(?:(\d{1,3}):)?(\d{2}):(\d{2})\.(\d{3})(?:\s+.*)?$/;
const SRT_TIMESTAMP_RANGE =
    /^\s*(\d{1,3}):(\d{2}):(\d{2}),(\d{3})\s*-->\s*(\d{1,3}):(\d{2}):(\d{2}),(\d{3})(?:\s+.*)?$/;
const VTT_VOICE_TAG = /^<v(?:\.[^>\s]+)?\s+([^>]+)>([\s\S]*)$/i;
const SPEAKER_PREFIX = /^([A-Za-z][A-Za-z0-9 .,'()-]{0,60}):\s+(.+)$/;
const DECISION_LINE = /^(?:[-*•]\s*)?(?:DECISION|DECIDED|AGREED|RESOLUTION)\s*:\s*(.+)$/i;
const INLINE_DECISION_PATTERN =
    /(?:^|[.!?;\n]\s+)(?:[-*•]\s*)?(?:DECISION|DECIDED|AGREED|RESOLUTION)\s*:\s*([^\n]+)/gi;

function stripInlineTags(text: string): string {
    return text
        .replace(/<\/?(?:v|c|i|b|u|lang|ruby|rt)\b[^>]*>/gi, '')
        .replace(/\s+/g, ' ')
        .trim();
}

function parseTimestampPartsToMs(
    hoursStr: string | undefined,
    minutesStr: string,
    secondsStr: string,
    millisStr: string
): number {
    const hours = hoursStr ? Number.parseInt(hoursStr, 10) : 0;
    const minutes = Number.parseInt(minutesStr, 10);
    const seconds = Number.parseInt(secondsStr, 10);
    const millis = Number.parseInt(millisStr, 10);
    const total = ((hours * 60 + minutes) * 60 + seconds) * 1000 + millis;
    return Number.isFinite(total) && total >= 0 ? total : 0;
}

function parseVttTimestampRange(line: string): { startMs: number; endMs: number } | null {
    const match = VTT_TIMESTAMP_RANGE.exec(line);
    if (!match) {
        return null;
    }
    const startMs = parseTimestampPartsToMs(match[1], match[2], match[3], match[4]);
    const rawEndMs = parseTimestampPartsToMs(match[5], match[6], match[7], match[8]);
    return { startMs, endMs: Math.max(startMs, rawEndMs) };
}

function parseSrtTimestampRange(line: string): { startMs: number; endMs: number } | null {
    const match = SRT_TIMESTAMP_RANGE.exec(line);
    if (!match) {
        return null;
    }
    const startMs = parseTimestampPartsToMs(match[1], match[2], match[3], match[4]);
    const rawEndMs = parseTimestampPartsToMs(match[5], match[6], match[7], match[8]);
    return { startMs, endMs: Math.max(startMs, rawEndMs) };
}

function parseProtobufDurationMs(duration: string | null | undefined): number | null {
    if (!duration) {
        return null;
    }
    const match = /^\s*(-?\d+(?:\.\d+)?)s\s*$/i.exec(duration);
    if (!match) {
        return null;
    }
    const seconds = Number.parseFloat(match[1]);
    if (!Number.isFinite(seconds) || seconds < 0) {
        return null;
    }
    return Math.round(seconds * 1000);
}

function countWords(text: string): number {
    const trimmed = text.trim();
    if (!trimmed) {
        return 0;
    }
    return trimmed.split(/\s+/).filter((token) => token.length > 0).length;
}

function computeTotalWordCount(segments: readonly ParsedTranscriptSegment[]): number {
    let total = 0;
    for (const seg of segments) {
        total += countWords(seg.Text);
    }
    return total;
}

function computeDurationMs(segments: readonly ParsedTranscriptSegment[]): number | null {
    let maxEnd = 0;
    for (const seg of segments) {
        if (seg.EndMs > maxEnd) {
            maxEnd = seg.EndMs;
        }
    }
    return maxEnd > 0 ? maxEnd : null;
}

function registerSpeaker(
    speakers: string[],
    speakerKeysByLower: Map<string, string>,
    speaker: string | null
): string | null {
    if (!speaker) {
        return null;
    }
    const normalized = speaker.trim();
    if (!normalized) {
        return null;
    }
    const lower = normalized.toLowerCase();
    const existingKey = speakerKeysByLower.get(lower);
    if (existingKey) {
        return existingKey;
    }
    speakers.push(normalized);
    const key = `SPEAKER_${speakers.length}`;
    speakerKeysByLower.set(lower, key);
    return key;
}

function appendMergedTurn(turns: ParsedTranscriptTurn[], speaker: string | null, rawText: string): void {
    const text = rawText.trim();
    if (!text) {
        return;
    }
    const prev = turns[turns.length - 1];
    if (prev && prev.Speaker && speaker && prev.Speaker.toLowerCase() === speaker.toLowerCase()) {
        prev.Text = `${prev.Text} ${text}`.replace(/\s+/g, ' ').trim();
        return;
    }
    turns.push({ Speaker: speaker ? speaker.trim() : null, Text: text });
}

function formatTurnsToPlainText(turns: readonly ParsedTranscriptTurn[]): string {
    return turns
        .map((turn) => (turn.Speaker ? `${turn.Speaker}: ${turn.Text}` : turn.Text))
        .join('\n');
}

function extractSpeakerAndText(line: string): { speaker: string | null; text: string } {
    const trimmed = line.trim();
    const voiceMatch = VTT_VOICE_TAG.exec(trimmed);
    if (voiceMatch) {
        const speaker = voiceMatch[1].trim();
        const text = stripInlineTags(voiceMatch[2]);
        return { speaker: speaker || null, text };
    }

    const cleaned = stripInlineTags(trimmed);
    const prefixMatch = SPEAKER_PREFIX.exec(cleaned);
    if (prefixMatch) {
        const candidateSpeaker = prefixMatch[1].trim();
        // Avoid treating directives like ACTION:, TODO:, DECISION:, NOTE: as speaker names.
        if (
            !/^(?:ACTION(?:\s+ITEM)?|TODO|FOLLOW[- ]UP|DECISION|DECIDED|AGREED|NOTE|SUMMARY|TOPIC)$/i.test(
                candidateSpeaker
            )
        ) {
            return { speaker: candidateSpeaker, text: prefixMatch[2].trim() };
        }
    }

    return { speaker: null, text: cleaned };
}

/**
 * Parses a WebVTT transcript (Zoom Cloud Recordings, Microsoft Teams Graph) into
 * timestamped `Segments`, speaker-merged `Turns`, and normalized `PlainText`.
 */
export function parseWebVttTranscript(vtt: string): ParsedTranscript {
    const lines = vtt.replace(/^\uFEFF/, '').split(/\r?\n/);
    const turns: ParsedTranscriptTurn[] = [];
    const segments: ParsedTranscriptSegment[] = [];
    const speakers: string[] = [];
    const speakerKeys = new Map<string, string>();

    let skippingBlock = false;
    let pendingCueLines: string[] = [];
    let currentRange: { startMs: number; endMs: number } = { startMs: 0, endMs: 0 };

    const flushCue = (): void => {
        if (pendingCueLines.length === 0) {
            return;
        }
        const combined = pendingCueLines.join(' ').trim();
        pendingCueLines = [];
        if (!combined) {
            return;
        }
        const { speaker, text } = extractSpeakerAndText(combined);
        if (!text) {
            return;
        }
        const speakerKey = registerSpeaker(speakers, speakerKeys, speaker);
        appendMergedTurn(turns, speaker, text);
        segments.push({
            Sequence: segments.length,
            StartMs: currentRange.startMs,
            EndMs: Math.max(currentRange.startMs, currentRange.endMs),
            Speaker: speaker,
            SpeakerKey: speakerKey,
            Text: text,
        });
    };

    for (let i = 0; i < lines.length; i++) {
        const trimmed = lines[i].trim();

        if (!trimmed) {
            flushCue();
            skippingBlock = false;
            continue;
        }

        if (/^WEBVTT(?:\s|$)/i.test(trimmed)) {
            continue;
        }

        if (/^(?:NOTE|STYLE|REGION)(?:\s|$)/i.test(trimmed)) {
            flushCue();
            skippingBlock = true;
            continue;
        }

        if (skippingBlock) {
            continue;
        }

        const range = parseVttTimestampRange(trimmed);
        if (range) {
            flushCue();
            currentRange = range;
            continue;
        }

        // Skip standalone cue identifiers immediately preceding a timestamp line
        const nextTrimmed = lines[i + 1]?.trim() ?? '';
        if (parseVttTimestampRange(nextTrimmed)) {
            continue;
        }

        pendingCueLines.push(trimmed);
    }

    flushCue();

    return {
        PlainText: formatTurnsToPlainText(turns),
        Speakers: speakers,
        Turns: turns,
        Segments: segments,
        Format: 'vtt',
        DurationMs: computeDurationMs(segments),
        WordCount: computeTotalWordCount(segments),
    };
}

/**
 * Parses a SubRip (`.srt`) transcript into timestamped `Segments` and speaker-labeled `PlainText`.
 */
export function parseSrtTranscript(srt: string): ParsedTranscript {
    const lines = srt.replace(/^\uFEFF/, '').split(/\r?\n/);
    const turns: ParsedTranscriptTurn[] = [];
    const segments: ParsedTranscriptSegment[] = [];
    const speakers: string[] = [];
    const speakerKeys = new Map<string, string>();

    let pendingCueLines: string[] = [];
    let currentRange: { startMs: number; endMs: number } = { startMs: 0, endMs: 0 };

    const flushCue = (): void => {
        if (pendingCueLines.length === 0) {
            return;
        }
        const combined = pendingCueLines.join(' ').trim();
        pendingCueLines = [];
        if (!combined) {
            return;
        }
        const { speaker, text } = extractSpeakerAndText(combined);
        if (!text) {
            return;
        }
        const speakerKey = registerSpeaker(speakers, speakerKeys, speaker);
        appendMergedTurn(turns, speaker, text);
        segments.push({
            Sequence: segments.length,
            StartMs: currentRange.startMs,
            EndMs: Math.max(currentRange.startMs, currentRange.endMs),
            Speaker: speaker,
            SpeakerKey: speakerKey,
            Text: text,
        });
    };

    for (let i = 0; i < lines.length; i++) {
        const trimmed = lines[i].trim();
        if (!trimmed) {
            flushCue();
            continue;
        }
        const range = parseSrtTimestampRange(trimmed);
        if (range) {
            flushCue();
            currentRange = range;
            continue;
        }
        const nextTrimmed = lines[i + 1]?.trim() ?? '';
        if (/^\d+$/.test(trimmed) && parseSrtTimestampRange(nextTrimmed)) {
            continue;
        }
        pendingCueLines.push(trimmed);
    }

    flushCue();

    return {
        PlainText: formatTurnsToPlainText(turns),
        Speakers: speakers,
        Turns: turns,
        Segments: segments,
        Format: 'srt',
        DurationMs: computeDurationMs(segments),
        WordCount: computeTotalWordCount(segments),
    };
}

/**
 * Normalizes Google Meet REST API v2 `TranscriptEntry` records into timestamped `Segments`,
 * `Turns`, and speaker-labeled `PlainText`.
 */
export function parseGoogleMeetTranscriptEntries(
    entries: readonly GoogleMeetTranscriptEntryInput[],
    participantNamesByResource?: ReadonlyMap<string, string>
): ParsedTranscript {
    const turns: ParsedTranscriptTurn[] = [];
    const segments: ParsedTranscriptSegment[] = [];
    const speakers: string[] = [];
    const speakerKeys = new Map<string, string>();

    // Determine earliest epoch startTime so RFC-3339 timestamps become clean relative ms offsets.
    let baseEpochMs: number | null = null;
    for (const entry of entries) {
        if (entry.startTime) {
            const parsedEpoch = Date.parse(entry.startTime);
            if (Number.isFinite(parsedEpoch) && (baseEpochMs === null || parsedEpoch < baseEpochMs)) {
                baseEpochMs = parsedEpoch;
            }
        }
    }

    for (const entry of entries) {
        const text = (entry.text ?? '').replace(/\s+/g, ' ').trim();
        if (!text) {
            continue;
        }

        const participantResource = entry.participant?.trim() || null;
        const resolvedSpeaker = participantResource
            ? participantNamesByResource?.get(participantResource) ?? participantResource
            : null;
        const speakerKey = registerSpeaker(speakers, speakerKeys, resolvedSpeaker);
        appendMergedTurn(turns, resolvedSpeaker, text);

        let startMs = parseProtobufDurationMs(entry.startOffset) ?? 0;
        let endMs = parseProtobufDurationMs(entry.endOffset) ?? startMs;

        if (entry.startTime && baseEpochMs !== null) {
            const parsedStart = Date.parse(entry.startTime);
            if (Number.isFinite(parsedStart)) {
                startMs = Math.max(0, parsedStart - baseEpochMs);
            }
        }
        if (entry.endTime && baseEpochMs !== null) {
            const parsedEnd = Date.parse(entry.endTime);
            if (Number.isFinite(parsedEnd)) {
                endMs = Math.max(startMs, parsedEnd - baseEpochMs);
            }
        }

        segments.push({
            Sequence: segments.length,
            StartMs: startMs,
            EndMs: Math.max(startMs, endMs),
            Speaker: resolvedSpeaker,
            SpeakerKey: speakerKey,
            Text: text,
        });
    }

    return {
        PlainText: formatTurnsToPlainText(turns),
        Speakers: speakers,
        Turns: turns,
        Segments: segments,
        Format: 'text',
        DurationMs: computeDurationMs(segments),
        WordCount: computeTotalWordCount(segments),
    };
}

function parsePlainTextTranscript(raw: string): ParsedTranscript {
    const lines = raw.replace(/^\uFEFF/, '').split(/\r?\n/);
    const turns: ParsedTranscriptTurn[] = [];
    const segments: ParsedTranscriptSegment[] = [];
    const speakers: string[] = [];
    const speakerKeys = new Map<string, string>();

    for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) {
            continue;
        }
        const { speaker, text } = extractSpeakerAndText(trimmed);
        if (!text) {
            continue;
        }
        const speakerKey = registerSpeaker(speakers, speakerKeys, speaker);
        turns.push({ Speaker: speaker, Text: text });
        segments.push({
            Sequence: segments.length,
            StartMs: 0,
            EndMs: 0,
            Speaker: speaker,
            SpeakerKey: speakerKey,
            Text: text,
        });
    }

    return {
        PlainText: formatTurnsToPlainText(turns),
        Speakers: speakers,
        Turns: turns,
        Segments: segments,
        Format: 'text',
        DurationMs: null,
        WordCount: computeTotalWordCount(segments),
    };
}

function resolveSegmentTimeMs(
    msValue: number | null | undefined,
    secondsFallback: number | null | undefined
): number {
    if (typeof msValue === 'number' && Number.isFinite(msValue) && msValue >= 0) {
        return Math.round(msValue);
    }
    if (typeof secondsFallback === 'number' && Number.isFinite(secondsFallback) && secondsFallback >= 0) {
        return Math.round(secondsFallback * 1000);
    }
    return 0;
}

function tryParseJsonTranscript(raw: string): ParsedTranscript | null {
    const trimmed = raw.trim();
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
        return null;
    }
    try {
        const parsed = JSON.parse(trimmed) as JsonTranscriptPayload | JsonTranscriptSegment[];
        if (!Array.isArray(parsed) && Array.isArray(parsed.entries)) {
            return parseGoogleMeetTranscriptEntries(parsed.entries);
        }
        const rawSegments = Array.isArray(parsed)
            ? parsed
            : Array.isArray(parsed.segments)
              ? parsed.segments
              : Array.isArray(parsed.utterances)
                ? parsed.utterances
                : null;

        if (rawSegments) {
            const turns: ParsedTranscriptTurn[] = [];
            const segments: ParsedTranscriptSegment[] = [];
            const speakers: string[] = [];
            const speakerKeys = new Map<string, string>();

            for (const seg of rawSegments) {
                const text = (seg.text ?? seg.content ?? '').trim();
                if (!text) {
                    continue;
                }
                const speaker =
                    (seg.speaker ?? seg.speaker_name ?? seg.speakerLabel ?? seg.name ?? '').trim() || null;
                const speakerKey = registerSpeaker(speakers, speakerKeys, speaker);
                const startMs = resolveSegmentTimeMs(
                    seg.startMs ?? seg.start_ms ?? seg.startTimeMs,
                    seg.start
                );
                const endMs = Math.max(
                    startMs,
                    resolveSegmentTimeMs(seg.endMs ?? seg.end_ms ?? seg.endTimeMs, seg.end)
                );

                appendMergedTurn(turns, speaker, text);
                segments.push({
                    Sequence: segments.length,
                    StartMs: startMs,
                    EndMs: endMs,
                    Speaker: speaker,
                    SpeakerKey: speakerKey,
                    Text: text,
                });
            }

            return {
                PlainText: formatTurnsToPlainText(turns),
                Speakers: speakers,
                Turns: turns,
                Segments: segments,
                Format: 'text',
                DurationMs: computeDurationMs(segments),
                WordCount: computeTotalWordCount(segments),
            };
        }

        if (!Array.isArray(parsed)) {
            const inner = (parsed.transcript ?? parsed.text ?? '').trim();
            if (inner) {
                return normalizeTranscriptText(inner);
            }
        }
        return null;
    } catch {
        return null;
    }
}

/**
 * Auto-detects WebVTT, SRT, JSON segment arrays, or plain text and normalizes into
 * timestamped `Segments`, speaker-merged `Turns`, and speaker-labeled `PlainText`.
 */
export function normalizeTranscriptText(
    raw: string,
    formatHint?: TranscriptFormat
): ParsedTranscript {
    const cleaned = raw.replace(/^\uFEFF/, '').trim();
    if (!cleaned) {
        return {
            PlainText: '',
            Speakers: [],
            Turns: [],
            Segments: [],
            Format: 'text',
            DurationMs: null,
            WordCount: 0,
        };
    }

    if (formatHint === 'vtt') {
        return parseWebVttTranscript(cleaned);
    }
    if (formatHint === 'srt') {
        return parseSrtTranscript(cleaned);
    }
    if (formatHint === 'json') {
        return tryParseJsonTranscript(cleaned) ?? parsePlainTextTranscript(cleaned);
    }

    if (/^WEBVTT(?:\s|$)/i.test(cleaned) || VTT_TIMESTAMP_RANGE.test(cleaned.split(/\r?\n/)[0] ?? '')) {
        return parseWebVttTranscript(cleaned);
    }

    const lines = cleaned.split(/\r?\n/);
    if (lines.some((line) => VTT_TIMESTAMP_RANGE.test(line.trim()))) {
        return parseWebVttTranscript(cleaned);
    }
    if (lines.some((line) => SRT_TIMESTAMP_RANGE.test(line.trim()))) {
        return parseSrtTranscript(cleaned);
    }

    const jsonParsed = tryParseJsonTranscript(cleaned);
    if (jsonParsed) {
        return jsonParsed;
    }

    return parsePlainTextTranscript(cleaned);
}

/**
 * Extracts explicit decision lines (`DECISION:`, `DECIDED:`, `AGREED:`, `RESOLUTION:`) from a transcript.
 */
export function extractDecisionsFromText(text: string): string[] {
    const decisions: string[] = [];
    const seen = new Set<string>();
    const addDecision = (raw: string): void => {
        const decision = raw.trim();
        const key = decision.toLowerCase();
        if (decision && !seen.has(key)) {
            seen.add(key);
            decisions.push(decision);
        }
    };

    for (const rawLine of text.split(/\r?\n/)) {
        const stripped = rawLine.replace(/^[A-Za-z][A-Za-z0-9 .,'()-]{0,60}:\s+/, '').trim();
        const lineMatch = DECISION_LINE.exec(stripped);
        if (lineMatch) {
            addDecision(lineMatch[1]);
            continue;
        }
        INLINE_DECISION_PATTERN.lastIndex = 0;
        let inlineMatch: RegExpExecArray | null;
        while ((inlineMatch = INLINE_DECISION_PATTERN.exec(stripped)) !== null) {
            addDecision(inlineMatch[1]);
        }
    }
    return decisions;
}
