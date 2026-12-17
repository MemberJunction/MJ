/**
 * Pure live captions (`lk.transcription`) types and parser shared by `LiveKitRoomCore`
 * and client UI caption panels.
 */

import { LIVEKIT_CANONICAL_ATTRIBUTES } from './topic-registry';
import type { LiveKitTextStreamEvent } from './types';

/** A single real-time or finalized live caption segment received on `lk.transcription`. */
export interface LiveKitCaptionSegment {
  /** Stable segment identifier (`lk.segment_id`) used to update interim text in place before finalization. */
  SegmentId: string;
  /** Participant identity of the speaker, when attributed. */
  SpeakerIdentity?: string;
  /** Human-readable speaker display name, when available. */
  SpeakerName?: string;
  /** Track SID of the transcribed audio track (`lk.transcribed_track_id`). */
  TranscribedTrackId?: string;
  /** Spoken text for this caption segment. */
  Text: string;
  /** Optional BCP-47 language code (e.g. `'en-US'`). */
  Language?: string;
  /** True once STT finalized this segment (`lk.transcription_final === 'true'`). */
  IsFinal: boolean;
  /** Relative offset or epoch-ms start timestamp in milliseconds. */
  StartTimeMs: number;
  /** Relative offset or epoch-ms end timestamp in milliseconds. */
  EndTimeMs?: number;
  /** Local epoch-ms receive timestamp. */
  ReceivedAt: number;
}

interface StructuredCaptionPayload {
  Kind?: string;
  SegmentId?: string;
  SpeakerIdentity?: string;
  SpeakerName?: string;
  TranscribedTrackId?: string;
  Text?: string;
  Language?: string;
  IsFinal?: boolean;
  StartTimeMs?: number;
  EndTimeMs?: number;
}

/**
 * Parses an incoming `lk.transcription` text stream event into a normalized {@link LiveKitCaptionSegment}.
 *
 * Accepts both LiveKit's attribute-annotated plain-text `lk.transcription` stream format
 * (`lk.segment_id`, `lk.transcribed_track_id`, `lk.transcription_final`) and MJ's structured
 * JSON caption envelope emitted by {@link import('@memberjunction/livekit-room-server').LiveKitCaptionsScribeService}.
 */
export function ParseTranscriptionTextStream(
  event: Pick<LiveKitTextStreamEvent, 'Text' | 'FromIdentity' | 'FromDisplayName' | 'Attributes' | 'StreamId' | 'ReceivedAt'>,
): LiveKitCaptionSegment | null {
  const rawText = event.Text?.trim();
  if (!rawText) {
    return null;
  }

  const attrs = event.Attributes ?? {};
  const attrSegmentId = attrs[LIVEKIT_CANONICAL_ATTRIBUTES.SegmentId];
  const attrTrackId = attrs[LIVEKIT_CANONICAL_ATTRIBUTES.TranscribedTrackId];
  const attrFinal = attrs[LIVEKIT_CANONICAL_ATTRIBUTES.TranscriptionFinal];

  if (rawText.startsWith('{')) {
    try {
      const parsed = JSON.parse(rawText) as StructuredCaptionPayload;
      if (parsed && typeof parsed === 'object' && typeof parsed.Text === 'string' && parsed.Text.trim().length > 0) {
        return {
          SegmentId: parsed.SegmentId?.trim() || attrSegmentId || event.StreamId || `seg-${event.ReceivedAt}`,
          SpeakerIdentity: parsed.SpeakerIdentity?.trim() || event.FromIdentity,
          SpeakerName: parsed.SpeakerName?.trim() || event.FromDisplayName || parsed.SpeakerIdentity?.trim() || event.FromIdentity,
          TranscribedTrackId: parsed.TranscribedTrackId?.trim() || attrTrackId,
          Text: parsed.Text.trim(),
          Language: parsed.Language?.trim(),
          IsFinal: typeof parsed.IsFinal === 'boolean' ? parsed.IsFinal : attrFinal === 'true',
          StartTimeMs: typeof parsed.StartTimeMs === 'number' && Number.isFinite(parsed.StartTimeMs) ? parsed.StartTimeMs : event.ReceivedAt,
          EndTimeMs: typeof parsed.EndTimeMs === 'number' && Number.isFinite(parsed.EndTimeMs) ? parsed.EndTimeMs : undefined,
          ReceivedAt: event.ReceivedAt,
        };
      }
    } catch {
      // Fall through to plain-text lk.transcription stream handling.
    }
  }

  return {
    SegmentId: attrSegmentId || event.StreamId || `seg-${event.ReceivedAt}`,
    SpeakerIdentity: event.FromIdentity,
    SpeakerName: event.FromDisplayName || event.FromIdentity,
    TranscribedTrackId: attrTrackId,
    Text: rawText,
    IsFinal: attrFinal === 'true',
    StartTimeMs: event.ReceivedAt,
    ReceivedAt: event.ReceivedAt,
  };
}

/** Merges an inbound {@link LiveKitCaptionSegment} into a chronological segment buffer by `SegmentId`. */
export function UpsertCaptionSegment(
  segments: readonly LiveKitCaptionSegment[],
  incoming: LiveKitCaptionSegment,
  maxSegments: number = 250,
): LiveKitCaptionSegment[] {
  const idx = segments.findIndex((s) => s.SegmentId === incoming.SegmentId);
  let next: LiveKitCaptionSegment[];
  if (idx >= 0) {
    next = segments.map((s, i) => (i === idx ? incoming : s));
  } else {
    next = [...segments, incoming];
  }
  if (next.length > maxSegments) {
    return next.slice(next.length - maxSegments);
  }
  return next;
}
