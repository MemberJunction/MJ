import type { SpeechTranscriptSegment } from '@memberjunction/ai';
import type { MJNotetakerRecordingShardEntity, MJNotetakerSessionParticipantEntity } from '@memberjunction/core-entities';
import { AssembledNotetakerSegment, MapSttSegmentsForChannel } from './notetaker-helpers';
import type { NotetakerPreSuppliedTranscriptSegment } from './notetaker-types';

/**
 * Validates and normalizes optional pre-supplied user live transcript segments
 * captured during a Live Call Agent session for mic-only fast-path finalization.
 */
export function NormalizePreSuppliedNotetakerSegments(
    raw: ReadonlyArray<NotetakerPreSuppliedTranscriptSegment> | undefined
): NotetakerPreSuppliedTranscriptSegment[] {
    if (!Array.isArray(raw) || raw.length === 0) {
        return [];
    }
    const normalized: NotetakerPreSuppliedTranscriptSegment[] = [];
    for (const seg of raw) {
        const text = typeof seg?.Text === 'string' ? seg.Text.trim() : '';
        if (!text) {
            continue;
        }
        const startMs =
            typeof seg.StartMs === 'number' && Number.isFinite(seg.StartMs) && seg.StartMs >= 0
                ? Math.floor(seg.StartMs)
                : 0;
        const endMs =
            typeof seg.EndMs === 'number' && Number.isFinite(seg.EndMs) && seg.EndMs >= startMs
                ? Math.floor(seg.EndMs)
                : startMs;
        normalized.push({
            StartMs: startMs,
            EndMs: endMs,
            Text: text,
            ...(typeof seg.SpeakerLabel === 'string' && seg.SpeakerLabel.trim()
                ? { SpeakerLabel: seg.SpeakerLabel.trim() }
                : {}),
        });
    }
    return normalized;
}

/**
 * Converts normalized pre-supplied live transcript segments into `SpeechTranscriptSegment[]`
 * with monotonically inferred end timestamps when individual turns omit explicit durations.
 */
export function BuildLiveFastPathSpeechSegments(
    segments: ReadonlyArray<NotetakerPreSuppliedTranscriptSegment>,
    fallbackDurationMs: number
): SpeechTranscriptSegment[] {
    return segments.map((seg, idx) => {
        const nextStart = segments[idx + 1]?.StartMs;
        const inferredEnd =
            seg.EndMs > seg.StartMs
                ? seg.EndMs
                : nextStart !== undefined && nextStart >= seg.StartMs
                  ? nextStart
                  : Math.max(seg.StartMs, fallbackDurationMs);
        return {
            StartMs: seg.StartMs,
            EndMs: inferredEnd,
            Text: seg.Text,
            IsFinal: true,
        };
    });
}

/**
 * Decodes mic-only shards for duration/retention parity and converts pre-supplied live transcript
 * turns into canonical `AssembledNotetakerSegment[]` without invoking cloud batch STT.
 */
export async function AssembleLiveTranscriptFastPath(params: {
    ChannelShards: Iterable<ReadonlyArray<MJNotetakerRecordingShardEntity>>;
    DecodeChannelShards: (shards: ReadonlyArray<MJNotetakerRecordingShardEntity>) => Promise<{ Wav: Buffer; DurationMs: number }>;
    PreSupplied: ReadonlyArray<NotetakerPreSuppliedTranscriptSegment>;
    OwnerUserID: string;
    OwnerDisplayName: string;
    ParticipantBySpeakerKey: ReadonlyMap<string, MJNotetakerSessionParticipantEntity>;
}): Promise<{ Segments: AssembledNotetakerSegment[]; DurationMs: number; Wavs: Buffer[] }> {
    let durationMs = 0;
    const wavs: Buffer[] = [];
    for (const shards of params.ChannelShards) {
        const assembled = await params.DecodeChannelShards(shards);
        durationMs = Math.max(durationMs, assembled.DurationMs);
        wavs.push(assembled.Wav);
    }
    const rawSegments = BuildLiveFastPathSpeechSegments(params.PreSupplied, durationMs);
    for (const seg of rawSegments) {
        durationMs = Math.max(durationMs, seg.EndMs);
    }
    const segments = MapSttSegmentsForChannel({
        Channel: 'Mic',
        RawSegments: rawSegments,
        OwnerUserID: params.OwnerUserID,
        OwnerDisplayName: params.OwnerDisplayName,
        ParticipantBySpeakerKey: params.ParticipantBySpeakerKey,
    });
    return { Segments: segments, DurationMs: durationMs, Wavs: wavs };
}
