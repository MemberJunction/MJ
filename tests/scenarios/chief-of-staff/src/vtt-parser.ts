import fs from 'node:fs';
import path from 'node:path';
import type { ParsedVttSegment, ParsedVttTranscript } from './types';

/** Parses a WebVTT timestamp (`HH:MM:SS.mmm` or `MM:SS.mmm`) into milliseconds. */
export function ParseVttTimestampMs(raw: string): number {
    const trimmed = raw.trim();
    const parts = trimmed.split(':');
    if (parts.length < 2 || parts.length > 3) {
        throw new Error(`Invalid WebVTT timestamp: "${raw}"`);
    }
    const secondsPart = parts[parts.length - 1];
    const minutesPart = parts[parts.length - 2];
    const hoursPart = parts.length === 3 ? parts[0] : '0';

    const hours = Number(hoursPart);
    const minutes = Number(minutesPart);
    const seconds = Number(secondsPart);

    if (!Number.isFinite(hours) || !Number.isFinite(minutes) || !Number.isFinite(seconds)) {
        throw new Error(`Non-numeric WebVTT timestamp: "${raw}"`);
    }
    return Math.round((hours * 3600 + minutes * 60 + seconds) * 1000);
}

/** Normalizes a speaker label into a deterministic lowercase key (`"Alex Mercer"` -> `"alex-mercer"`). */
export function NormalizeSpeakerKey(label: string): string {
    const clean = label
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
    return clean || 'speaker-unknown';
}

function countWords(text: string): number {
    const trimmed = text.trim();
    if (!trimmed) {
        return 0;
    }
    return trimmed.split(/\s+/).length;
}

/**
 * Parses WebVTT transcript text with `<v Speaker Name>` voice tags into strongly typed
 * diarized transcript segments suitable for `MJ: Transcripts` and `MJ: Transcript Segments`.
 */
export function ParseWebVttContent(content: string, fileName: string): ParsedVttTranscript {
    const normalized = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const blocks = normalized.split(/\n{2,}/);
    const segments: ParsedVttSegment[] = [];
    const speakerSet = new Set<string>();
    let sequence = 0;

    for (const rawBlock of blocks) {
        const lines = rawBlock
            .split('\n')
            .map((line) => line.trim())
            .filter((line) => line.length > 0);
        if (lines.length === 0 || lines[0].startsWith('WEBVTT') || lines[0].startsWith('NOTE')) {
            continue;
        }

        const timeLineIndex = lines.findIndex((line) => line.includes('-->'));
        if (timeLineIndex === -1) {
            continue;
        }

        const timeLine = lines[timeLineIndex];
        const arrowIdx = timeLine.indexOf('-->');
        const startRaw = timeLine.slice(0, arrowIdx).trim();
        const endRaw = timeLine
            .slice(arrowIdx + 3)
            .trim()
            .split(/\s+/)[0];

        const startMs = ParseVttTimestampMs(startRaw);
        const endMs = ParseVttTimestampMs(endRaw);
        const rawText = lines.slice(timeLineIndex + 1).join(' ').trim();
        if (!rawText) {
            continue;
        }

        let speakerLabel = 'Unknown Speaker';
        let text = rawText;

        if (rawText.startsWith('<v ')) {
            const closeBracketIdx = rawText.indexOf('>');
            if (closeBracketIdx > 3) {
                speakerLabel = rawText.slice(3, closeBracketIdx).trim();
                text = rawText.slice(closeBracketIdx + 1).replace(/<\/v>/g, '').trim();
            }
        }

        sequence += 1;
        const speakerKey = NormalizeSpeakerKey(speakerLabel);
        speakerSet.add(speakerLabel);

        segments.push({
            sequence,
            startMs,
            endMs,
            speakerKey,
            speakerLabel,
            text,
            wordCount: countWords(text),
        });
    }

    const durationMs = segments.length > 0 ? Math.max(...segments.map((s) => s.endMs)) : 0;
    const totalWordCount = segments.reduce((sum, s) => sum + s.wordCount, 0);
    const fullText = segments.map((s) => `${s.speakerLabel}: ${s.text}`).join('\n');

    return {
        fileName,
        segments,
        durationMs,
        totalWordCount,
        speakers: Array.from(speakerSet),
        fullText,
    };
}

/** Loads and parses a `.vtt` transcript file from the scenario fixtures directory. */
export function LoadWebVttFixture(fixturesDir: string, fileName: string): ParsedVttTranscript {
    const filePath = path.join(fixturesDir, 'transcripts', fileName);
    const raw = fs.readFileSync(filePath, 'utf8');
    return ParseWebVttContent(raw, fileName);
}
