/**
 * @fileoverview Server-side opt-in Live Captions Scribe backed by {@link BaseSpeechToText} (D6)
 * and persisted to `MJ: Transcripts`, `MJ: Transcription Runs`, `MJ: Transcript Segments`, and
 * an `MJ: Files` WebVTT sidecar linked via `Meeting.TranscriptID` and `Meeting.CaptionsFileID` (D9).
 *
 * Strictly replaces any browser-side WebSpeech relay with authoritative server STT execution.
 *
 * @module @memberjunction/livekit-room-server
 */

import { DataPacket_Kind, RoomServiceClient } from 'livekit-server-sdk';
import { BaseSpeechToText, type SpeechResult } from '@memberjunction/ai';
import { LIVEKIT_CANONICAL_ATTRIBUTES } from '@memberjunction/ai-bridge-livekit';
import { CompositeKey, IMetadataProvider, Metadata, RunView, type UserInfo } from '@memberjunction/core';
import type {
  MJFileEntity,
  MJMeetingEntity,
  MJTranscriptEntity,
  MJTranscriptionRunEntity,
  MJTranscriptSegmentEntity,
} from '@memberjunction/core-entities';
import type { LiveKitServerConfig } from './livekit-token-service';
import { WsToHttpUrl } from './livekit-egress-service';

/** Canonical LiveKit topic used for real-time server captions (`lk.transcription`). */
export const LIVEKIT_TRANSCRIPTION_TOPIC = 'lk.transcription' as const;

/** Normalized caption cue tracked during a live scribe session and serialized into WebVTT. */
export interface WebVTTCaptionSegment {
  /** Monotonic zero-based sequence order within the session's transcription run. */
  Sequence: number;
  /** Unique segment identifier propagated over `lk.segment_id`. */
  SegmentId: string;
  /** Offset in milliseconds from the beginning of the scribe session. */
  StartMs: number;
  /** End offset in milliseconds from the beginning of the scribe session (`>= StartMs`). */
  EndMs: number;
  /** Stable participant identity of the speaker, when attributed. */
  SpeakerIdentity?: string;
  /** Display name rendered in WebVTT `<v ...>` tags and client caption panels. */
  SpeakerLabel?: string;
  /** Authenticated `MJ: Users` ID when the speaker corresponds to a known user. */
  SpeakerUserID?: string;
  /** LiveKit track SID when the audio came from a specific published track. */
  TranscribedTrackId?: string;
  /** Transcribed UTF-8 utterance text. */
  Text: string;
  /** Optional BCP-47 language tag (e.g. `'en-US'`). */
  Language?: string;
  /** Optional STT confidence score between 0 and 1. */
  Confidence?: number;
  /** Whether STT marked this segment finalized. */
  IsFinal: boolean;
}

/** Envelope serialized over LiveKit `lk.transcription` when publishing server captions. */
export interface PublishedCaptionEnvelope {
  /** Wire discriminator fixed to `'lk.transcription'`. */
  Kind: 'lk.transcription';
  /** Segment identifier (`lk.segment_id`). */
  SegmentId: string;
  /** Attributed speaker identity. */
  SpeakerIdentity?: string;
  /** Human-readable speaker name. */
  SpeakerName?: string;
  /** Audio track SID. */
  TranscribedTrackId?: string;
  /** Utterance text. */
  Text: string;
  /** Language tag if reported. */
  Language?: string;
  /** Finalization flag (`lk.transcription_final`). */
  IsFinal: boolean;
  /** Relative session offset in milliseconds. */
  StartTimeMs: number;
  /** End offset in milliseconds. */
  EndTimeMs: number;
}

/** Outbound transport publisher invoked by {@link LiveKitCaptionsScribeService} for each caption cue. */
export type CaptionsScribePublisher = (
  roomName: string,
  payload: string,
  attributes: Readonly<Record<string, string>>,
) => Promise<void>;

/** Callback storing the generated `.vtt` file bytes into MJStorage / `MJ: Files` and returning the `FileID`. */
export type CaptionsWebVTTSaver = (params: {
  MeetingID: string;
  RoomName: string;
  FileName: string;
  WebVTTContent: string;
  ContentType: 'text/vtt';
  ContextUser: UserInfo;
}) => Promise<string | null>;

/** Persistence contract implemented by MemberJunction metadata/entities or unit-test doubles. */
export interface ICaptionsScribePersistence {
  CreateTranscriptSession(params: {
    MeetingID: string;
    RoomName: string;
    Title: string;
    OwnerUserID: string;
    ProviderName: string;
    LanguageCode: string;
    ContextUser: UserInfo;
  }): Promise<{ TranscriptID: string; TranscriptionRunID: string }>;

  AppendSegment(params: {
    TranscriptID: string;
    TranscriptionRunID: string;
    Segment: WebVTTCaptionSegment;
    ContextUser: UserInfo;
  }): Promise<void>;

  FinalizeTranscript(params: {
    MeetingID: string;
    TranscriptID: string;
    TranscriptionRunID: string;
    CaptionsFileID: string | null;
    SegmentCount: number;
    DurationMs: number;
    ContextUser: UserInfo;
  }): Promise<void>;
}

/** Options to start an opt-in captions scribe session for a meeting room. */
export interface StartCaptionsScribeParams {
  /** `MJ: Meetings` primary key. */
  MeetingID: string;
  /** Normalized LiveKit room name. */
  RoomName: string;
  /** Human-readable meeting title used for transcript naming and `.vtt` filename. */
  Title?: string;
  /** Owning user's `MJ: Users` ID for `Transcript.OwnerUserID`. */
  OwnerUserID: string;
  /** Server execution user context used for MJ entity writes. */
  ContextUser: UserInfo;
  /** Server {@link BaseSpeechToText} driver (D6 — never browser WebSpeech). */
  SpeechToText: BaseSpeechToText;
  /** Optional model identifier passed to {@link BaseSpeechToText.SpeechToText}. */
  ModelName?: string;
  /** Optional BCP-47 language code (defaults to `'en-US'`). */
  LanguageCode?: string;
  /** Optional provider display name (defaults to `'BaseSpeechToText'`). */
  ProviderName?: string;
}

/** Audio chunk submitted to an active captions scribe session. */
export interface ScribeAudioChunkInput {
  /** Encoded audio bytes (WAV, Opus, WebM, MP3, etc.). */
  AudioData: Buffer;
  /** Original/generated filename hint required by multipart STT APIs (defaults to `'audio.webm'`). */
  FileName?: string;
  /** MIME content type (defaults to `'audio/webm'`). */
  MimeType?: string;
  /** Speaker LiveKit participant identity. */
  SpeakerIdentity?: string;
  /** Speaker display name for captions and WebVTT voice tags. */
  SpeakerLabel?: string;
  /** Optional authenticated `MJ: Users` ID when the speaker is an MJ user. */
  SpeakerUserID?: string;
  /** Optional LiveKit track SID. */
  TranscribedTrackId?: string;
  /** Explicit segment start offset in ms; inferred from session clock when omitted. */
  StartMs?: number;
  /** Explicit segment duration in ms when `SpeechToText` doesn't report usage duration. */
  DurationMs?: number;
}

/** Runtime state snapshot of an active or finalized scribe session. */
export interface CaptionsScribeSessionState {
  MeetingID: string;
  RoomName: string;
  TranscriptID: string;
  TranscriptionRunID: string;
  LanguageCode: string;
  StartedAtMs: number;
  Active: boolean;
  SegmentCount: number;
  CaptionsFileID: string | null;
}

/** Summary returned when stopping a live captions scribe session. */
export interface StopCaptionsScribeResult {
  MeetingID: string;
  TranscriptID: string;
  TranscriptionRunID: string;
  CaptionsFileID: string | null;
  WebVTTContent: string;
  SegmentCount: number;
}

const MS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;
const MINUTES_PER_HOUR = 60;

/** Formats a millisecond offset (`>= 0`) into canonical WebVTT `HH:MM:SS.mmm` timestamp format. */
export function FormatWebVTTTimestamp(offsetMs: number): string {
  const clamped = Math.max(0, Math.round(Number.isFinite(offsetMs) ? offsetMs : 0));
  const hours = Math.floor(clamped / (MS_PER_SECOND * SECONDS_PER_MINUTE * MINUTES_PER_HOUR));
  const remAfterHours = clamped % (MS_PER_SECOND * SECONDS_PER_MINUTE * MINUTES_PER_HOUR);
  const minutes = Math.floor(remAfterHours / (MS_PER_SECOND * SECONDS_PER_MINUTE));
  const remAfterMinutes = remAfterHours % (MS_PER_SECOND * SECONDS_PER_MINUTE);
  const seconds = Math.floor(remAfterMinutes / MS_PER_SECOND);
  const ms = remAfterMinutes % MS_PER_SECOND;

  const hh = String(hours).padStart(2, '0');
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  const mmm = String(ms).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${mmm}`;
}

function escapeWebVTTText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .trim();
}

function escapeWebVTTVoiceLabel(label: string): string {
  return label.replace(/[\r\n<>]/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Serializes chronological caption segments into a valid W3C WebVTT (`text/vtt`) document.
 */
export function FormatWebVTT(segments: readonly WebVTTCaptionSegment[]): string {
  const sorted = [...segments]
    .filter((seg) => seg.Text && seg.Text.trim().length > 0)
    .sort((a, b) => (a.Sequence !== b.Sequence ? a.Sequence - b.Sequence : a.StartMs - b.StartMs));

  const lines: string[] = ['WEBVTT', ''];
  for (const seg of sorted) {
    const start = Math.max(0, seg.StartMs);
    const end = Math.max(start + 1, seg.EndMs);
    const cleanedText = escapeWebVTTText(seg.Text);
    if (!cleanedText) {
      continue;
    }
    lines.push(`${seg.Sequence + 1}`);
    lines.push(`${FormatWebVTTTimestamp(start)} --> ${FormatWebVTTTimestamp(end)}`);
    const speaker = seg.SpeakerLabel || seg.SpeakerIdentity;
    if (speaker) {
      const safeVoice = escapeWebVTTVoiceLabel(speaker);
      lines.push(safeVoice ? `<v ${safeVoice}>${cleanedText}` : cleanedText);
    } else {
      lines.push(cleanedText);
    }
    lines.push('');
  }
  return lines.join('\n');
}

/**
 * Default database-backed persistence adapter storing scribe state into `MJ: Transcripts`,
 * `MJ: Transcription Runs`, `MJ: Transcript Segments`, and `MJ: Meetings.TranscriptID` / `CaptionsFileID`.
 */
export class MJCaptionsScribePersistence implements ICaptionsScribePersistence {
  constructor(private readonly provider?: IMetadataProvider) {}

  private get md(): IMetadataProvider {
    return this.provider ?? Metadata.Provider;
  }

  public async CreateTranscriptSession(params: {
    MeetingID: string;
    RoomName: string;
    Title: string;
    OwnerUserID: string;
    ProviderName: string;
    LanguageCode: string;
    ContextUser: UserInfo;
  }): Promise<{ TranscriptID: string; TranscriptionRunID: string }> {
    const meetingsEntityId = await this.resolveMeetingsEntityId(params.ContextUser);

    const transcript = await this.md.GetEntityObject<MJTranscriptEntity>('MJ: Transcripts', params.ContextUser);
    transcript.NewRecord();
    transcript.Title = params.Title || `Live Captions — ${params.RoomName}`;
    transcript.SourceKind = 'LiveKit';
    transcript.OwnerUserID = params.OwnerUserID;
    transcript.VisibilityScope = 'Participants';
    if (meetingsEntityId) {
      transcript.HostEntityID = meetingsEntityId;
      transcript.HostRecordID = params.MeetingID;
    }
    transcript.LanguageCode = params.LanguageCode;
    transcript.Status = 'Streaming';
    if (!(await transcript.Save())) {
      throw new Error(`Failed to create MJ: Transcripts row: ${transcript.LatestResult?.Message ?? 'unknown error'}`);
    }

    const run = await this.md.GetEntityObject<MJTranscriptionRunEntity>('MJ: Transcription Runs', params.ContextUser);
    run.NewRecord();
    run.TranscriptID = transcript.ID;
    run.RunNumber = 1;
    run.RunKind = 'Initial';
    run.ExecutionLocation = 'Cloud';
    run.ProviderName = params.ProviderName;
    run.DiarizationMethod = 'DualTrack';
    run.Status = 'Running';
    run.StartedAt = new Date();
    if (!(await run.Save())) {
      throw new Error(`Failed to create MJ: Transcription Runs row: ${run.LatestResult?.Message ?? 'unknown error'}`);
    }

    // Link Meeting.TranscriptID immediately so downstream viewers can follow live captions.
    const meeting = await this.md.GetEntityObject<MJMeetingEntity>('MJ: Meetings', params.ContextUser);
    if (await meeting.InnerLoad(CompositeKey.FromID(params.MeetingID))) {
      meeting.TranscriptID = transcript.ID;
      await meeting.Save();
    }

    return { TranscriptID: transcript.ID, TranscriptionRunID: run.ID };
  }

  public async AppendSegment(params: {
    TranscriptID: string;
    TranscriptionRunID: string;
    Segment: WebVTTCaptionSegment;
    ContextUser: UserInfo;
  }): Promise<void> {
    const seg = await this.md.GetEntityObject<MJTranscriptSegmentEntity>('MJ: Transcript Segments', params.ContextUser);
    seg.NewRecord();
    seg.TranscriptID = params.TranscriptID;
    seg.TranscriptionRunID = params.TranscriptionRunID;
    seg.Sequence = params.Segment.Sequence;
    seg.StartMs = Math.max(0, Math.round(params.Segment.StartMs));
    seg.EndMs = Math.max(seg.StartMs, Math.round(params.Segment.EndMs));
    seg.AudioChannel = 'Mixed';
    seg.SpeakerKey = params.Segment.SpeakerIdentity ?? null;
    seg.SpeakerLabel = params.Segment.SpeakerLabel ?? params.Segment.SpeakerIdentity ?? null;
    if (params.Segment.SpeakerUserID) {
      seg.SpeakerUserID = params.Segment.SpeakerUserID;
    }
    seg.Text = params.Segment.Text;
    if (typeof params.Segment.Confidence === 'number') {
      seg.Confidence = Number(params.Segment.Confidence.toFixed(4));
    }
    seg.IsFinal = params.Segment.IsFinal;
    if (!(await seg.Save())) {
      throw new Error(`Failed to save MJ: Transcript Segments row: ${seg.LatestResult?.Message ?? 'unknown error'}`);
    }
  }

  public async FinalizeTranscript(params: {
    MeetingID: string;
    TranscriptID: string;
    TranscriptionRunID: string;
    CaptionsFileID: string | null;
    SegmentCount: number;
    DurationMs: number;
    ContextUser: UserInfo;
  }): Promise<void> {
    const run = await this.md.GetEntityObject<MJTranscriptionRunEntity>('MJ: Transcription Runs', params.ContextUser);
    if (await run.InnerLoad(CompositeKey.FromID(params.TranscriptionRunID))) {
      run.Status = 'Completed';
      run.CompletedAt = new Date();
      run.SegmentCount = params.SegmentCount;
      await run.Save();
    }

    const transcript = await this.md.GetEntityObject<MJTranscriptEntity>('MJ: Transcripts', params.ContextUser);
    if (await transcript.InnerLoad(CompositeKey.FromID(params.TranscriptID))) {
      transcript.Status = 'Ready';
      transcript.ActiveTranscriptionRunID = params.TranscriptionRunID;
      transcript.SegmentCount = params.SegmentCount;
      if (params.DurationMs > 0) {
        transcript.DurationMs = Math.round(params.DurationMs);
      }
      await transcript.Save();
    }

    const meeting = await this.md.GetEntityObject<MJMeetingEntity>('MJ: Meetings', params.ContextUser);
    if (await meeting.InnerLoad(CompositeKey.FromID(params.MeetingID))) {
      meeting.TranscriptID = params.TranscriptID;
      if (params.CaptionsFileID) {
        meeting.CaptionsFileID = params.CaptionsFileID;
      }
      if (!(await meeting.Save())) {
        throw new Error(`Failed to update MJ: Meetings captions links: ${meeting.LatestResult?.Message ?? 'unknown error'}`);
      }
    }
  }

  private async resolveMeetingsEntityId(contextUser: UserInfo): Promise<string | null> {
    const entity = this.md.EntityByName('MJ: Meetings');
    if (entity) {
      return entity.ID;
    }
    const rv = new RunView();
    const res = await rv.RunView<{ ID: string }>(
      {
        EntityName: 'MJ: Entities',
        Fields: ['ID'],
        ExtraFilter: "Name = 'MJ: Meetings'",
        ResultType: 'simple',
      },
      contextUser,
    );
    return res.Success && res.Results.length > 0 ? res.Results[0].ID : null;
  }
}

/** Default WebVTT file creator writing an `MJ: Files` row when no custom storage uploader is injected. */
export async function DefaultCreateWebVTTFileRecord(
  params: {
    MeetingID: string;
    RoomName: string;
    FileName: string;
    WebVTTContent: string;
    ContentType: 'text/vtt';
    ContextUser: UserInfo;
  },
  provider?: IMetadataProvider,
): Promise<string | null> {
  const rv = provider ? RunView.FromMetadataProvider(provider) : new RunView();
  const providersRes = await rv.RunView<{ ID: string }>(
    {
      EntityName: 'MJ: File Storage Providers',
      Fields: ['ID'],
      OrderBy: 'Priority ASC, Name ASC',
      MaxRows: 1,
      ResultType: 'simple',
    },
    params.ContextUser,
  );
  if (!providersRes.Success || providersRes.Results.length === 0) {
    return null;
  }

  const md = provider ?? Metadata.Provider;
  const file = await md.GetEntityObject<MJFileEntity>('MJ: Files', params.ContextUser);
  file.NewRecord();
  file.Name = params.FileName;
  file.Description = `WebVTT live captions sidecar for LiveKit room ${params.RoomName}`;
  file.ProviderID = providersRes.Results[0].ID;
  file.ContentType = params.ContentType;
  file.ProviderKey = `meetings/${params.MeetingID}/captions/${params.FileName}`;
  file.Status = 'Uploaded';
  if (!(await file.Save())) {
    return null;
  }
  return file.ID;
}

interface InternalSession {
  MeetingID: string;
  RoomName: string;
  Title: string;
  TranscriptID: string;
  TranscriptionRunID: string;
  LanguageCode: string;
  ModelName: string;
  StartedAtMs: number;
  Active: boolean;
  NextSequence: number;
  CaptionsFileID: string | null;
  ContextUser: UserInfo;
  SpeechToText: BaseSpeechToText;
  Segments: WebVTTCaptionSegment[];
}

/**
 * Coordinates opt-in server-side live captioning using {@link BaseSpeechToText}, publishes
 * real-time captions on `lk.transcription`, persists structured transcript records, and
 * emits a downloadable WebVTT sidecar linked from `Meeting.CaptionsFileID`.
 */
export class LiveKitCaptionsScribeService {
  private readonly sessions = new Map<string, InternalSession>();
  private readonly encoder = new TextEncoder();

  constructor(
    private readonly persistence: ICaptionsScribePersistence = new MJCaptionsScribePersistence(),
    private readonly publisher?: CaptionsScribePublisher,
    private readonly webVTTSaver: CaptionsWebVTTSaver = DefaultCreateWebVTTFileRecord,
  ) {}

  /** Builds a default {@link CaptionsScribePublisher} over LiveKit `RoomServiceClient.sendData`. */
  public static CreateLiveKitPublisher(config: LiveKitServerConfig): CaptionsScribePublisher {
    const client = new RoomServiceClient(WsToHttpUrl(config.ServerUrl), config.ApiKey, config.ApiSecret);
    return async (roomName: string, payload: string): Promise<void> => {
      await client.sendData(roomName, new TextEncoder().encode(payload), DataPacket_Kind.RELIABLE, {
        topic: LIVEKIT_TRANSCRIPTION_TOPIC,
      });
    };
  }

  /**
   * Starts an opt-in captions scribe session for `params.MeetingID`. Safe to call idempotently
   * while already active (returns the active session state).
   */
  public async StartSession(params: StartCaptionsScribeParams): Promise<CaptionsScribeSessionState> {
    const existing = this.sessions.get(params.MeetingID);
    if (existing && existing.Active) {
      return this.toSessionState(existing);
    }

    const languageCode = params.LanguageCode?.trim() || 'en-US';
    const providerName = params.ProviderName?.trim() || 'BaseSpeechToText';
    const title = params.Title?.trim() || `Live Captions — ${params.RoomName}`;

    const created = await this.persistence.CreateTranscriptSession({
      MeetingID: params.MeetingID,
      RoomName: params.RoomName,
      Title: title,
      OwnerUserID: params.OwnerUserID,
      ProviderName: providerName,
      LanguageCode: languageCode,
      ContextUser: params.ContextUser,
    });

    const session: InternalSession = {
      MeetingID: params.MeetingID,
      RoomName: params.RoomName,
      Title: title,
      TranscriptID: created.TranscriptID,
      TranscriptionRunID: created.TranscriptionRunID,
      LanguageCode: languageCode,
      ModelName: params.ModelName?.trim() || 'whisper-1',
      StartedAtMs: Date.now(),
      Active: true,
      NextSequence: 0,
      CaptionsFileID: null,
      ContextUser: params.ContextUser,
      SpeechToText: params.SpeechToText,
      Segments: [],
    };
    this.sessions.set(params.MeetingID, session);
    return this.toSessionState(session);
  }

  /** Returns the current session snapshot for `meetingId`, if initialized. */
  public GetSessionState(meetingId: string): CaptionsScribeSessionState | null {
    const session = this.sessions.get(meetingId);
    return session ? this.toSessionState(session) : null;
  }

  /**
   * Transcribes an audio chunk using {@link BaseSpeechToText.SpeechToText}, broadcasts the
   * resulting cues on `lk.transcription`, and persists finalized segments to `MJ: Transcript Segments`.
   */
  public async TranscribeAudioChunk(meetingId: string, input: ScribeAudioChunkInput): Promise<WebVTTCaptionSegment[]> {
    const session = this.sessions.get(meetingId);
    if (!session || !session.Active) {
      throw new Error(`No active captions scribe session for meeting ${meetingId}`);
    }

    const result: SpeechResult = await session.SpeechToText.SpeechToText({
      audioData: input.AudioData,
      audioFile: '',
      fileName: input.FileName ?? 'audio.webm',
      model: session.ModelName,
      language: session.LanguageCode,
    });

    if (!result.success) {
      throw new Error(result.errorMessage || 'SpeechToText transcription failed');
    }

    const baseStartMs =
      typeof input.StartMs === 'number' && Number.isFinite(input.StartMs)
        ? Math.max(0, input.StartMs)
        : Math.max(0, Date.now() - session.StartedAtMs);

    const producedSegments = this.normalizeSpeechResultSegments(session, result, input, baseStartMs);
    for (const seg of producedSegments) {
      session.Segments.push(seg);
      await this.persistence.AppendSegment({
        TranscriptID: session.TranscriptID,
        TranscriptionRunID: session.TranscriptionRunID,
        Segment: seg,
        ContextUser: session.ContextUser,
      });

      if (this.publisher) {
        const envelope: PublishedCaptionEnvelope = {
          Kind: LIVEKIT_TRANSCRIPTION_TOPIC,
          SegmentId: seg.SegmentId,
          SpeakerIdentity: seg.SpeakerIdentity,
          SpeakerName: seg.SpeakerLabel,
          TranscribedTrackId: seg.TranscribedTrackId,
          Text: seg.Text,
          Language: seg.Language,
          IsFinal: seg.IsFinal,
          StartTimeMs: seg.StartMs,
          EndTimeMs: seg.EndMs,
        };
        const attributes: Record<string, string> = {
          [LIVEKIT_CANONICAL_ATTRIBUTES.SegmentId]: seg.SegmentId,
          [LIVEKIT_CANONICAL_ATTRIBUTES.TranscriptionFinal]: seg.IsFinal ? 'true' : 'false',
          ...(seg.TranscribedTrackId ? { [LIVEKIT_CANONICAL_ATTRIBUTES.TranscribedTrackId]: seg.TranscribedTrackId } : {}),
        };
        await this.publisher(session.RoomName, JSON.stringify(envelope), attributes);
      }
    }

    return producedSegments;
  }

  /**
   * Stops the active scribe session, compiles the WebVTT sidecar, persists the `MJ: Files` row,
   * and stamps `Meeting.TranscriptID` and `Meeting.CaptionsFileID`.
   */
  public async StopAndFinalize(meetingId: string): Promise<StopCaptionsScribeResult> {
    const session = this.sessions.get(meetingId);
    if (!session) {
      throw new Error(`Captions scribe session not found for meeting ${meetingId}`);
    }

    session.Active = false;
    const webVTTContent = FormatWebVTT(session.Segments);
    const safeRoom = session.RoomName.replace(/[^a-zA-Z0-9_-]/g, '-');
    const fileName = `${safeRoom}-captions.vtt`;
    const captionsFileID = await this.webVTTSaver({
      MeetingID: session.MeetingID,
      RoomName: session.RoomName,
      FileName: fileName,
      WebVTTContent: webVTTContent,
      ContentType: 'text/vtt',
      ContextUser: session.ContextUser,
    });
    session.CaptionsFileID = captionsFileID;

    const maxEndMs = session.Segments.reduce((max, s) => Math.max(max, s.EndMs), 0);
    await this.persistence.FinalizeTranscript({
      MeetingID: session.MeetingID,
      TranscriptID: session.TranscriptID,
      TranscriptionRunID: session.TranscriptionRunID,
      CaptionsFileID: captionsFileID,
      SegmentCount: session.Segments.length,
      DurationMs: maxEndMs,
      ContextUser: session.ContextUser,
    });

    return {
      MeetingID: session.MeetingID,
      TranscriptID: session.TranscriptID,
      TranscriptionRunID: session.TranscriptionRunID,
      CaptionsFileID: captionsFileID,
      WebVTTContent: webVTTContent,
      SegmentCount: session.Segments.length,
    };
  }

  private normalizeSpeechResultSegments(
    session: InternalSession,
    result: SpeechResult,
    input: ScribeAudioChunkInput,
    baseStartMs: number,
  ): WebVTTCaptionSegment[] {
    if (result.Segments && result.Segments.length > 0) {
      return result.Segments
        .filter((s) => s.Text && s.Text.trim().length > 0)
        .map((s) => {
          const seq = session.NextSequence++;
          const startMs = Math.max(0, Math.round(baseStartMs + s.StartMs));
          const endMs = Math.max(startMs + 1, Math.round(baseStartMs + s.EndMs));
          return {
            Sequence: seq,
            SegmentId: `${session.TranscriptionRunID}-${seq}`,
            StartMs: startMs,
            EndMs: endMs,
            SpeakerIdentity: input.SpeakerIdentity,
            SpeakerLabel: s.SpeakerLabel ?? input.SpeakerLabel ?? input.SpeakerIdentity,
            SpeakerUserID: input.SpeakerUserID,
            TranscribedTrackId: input.TranscribedTrackId,
            Text: s.Text.trim(),
            Language: session.LanguageCode,
            Confidence: s.Confidence,
            IsFinal: s.IsFinal ?? true,
          };
        });
    }

    const content = result.content?.trim();
    if (!content) {
      return [];
    }
    const seq = session.NextSequence++;
    const durationFromUsage =
      typeof result.DurationSeconds === 'number' && Number.isFinite(result.DurationSeconds)
        ? Math.max(500, Math.round(result.DurationSeconds * MS_PER_SECOND))
        : (input.DurationMs ?? 2000);
    return [
      {
        Sequence: seq,
        SegmentId: `${session.TranscriptionRunID}-${seq}`,
        StartMs: Math.max(0, Math.round(baseStartMs)),
        EndMs: Math.max(1, Math.round(baseStartMs + durationFromUsage)),
        SpeakerIdentity: input.SpeakerIdentity,
        SpeakerLabel: input.SpeakerLabel ?? input.SpeakerIdentity,
        SpeakerUserID: input.SpeakerUserID,
        TranscribedTrackId: input.TranscribedTrackId,
        Text: content,
        Language: session.LanguageCode,
        IsFinal: true,
      },
    ];
  }

  private toSessionState(session: InternalSession): CaptionsScribeSessionState {
    return {
      MeetingID: session.MeetingID,
      RoomName: session.RoomName,
      TranscriptID: session.TranscriptID,
      TranscriptionRunID: session.TranscriptionRunID,
      LanguageCode: session.LanguageCode,
      StartedAtMs: session.StartedAtMs,
      Active: session.Active,
      SegmentCount: session.Segments.length,
      CaptionsFileID: session.CaptionsFileID,
    };
  }
}
