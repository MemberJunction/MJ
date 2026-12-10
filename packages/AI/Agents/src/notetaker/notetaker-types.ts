import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type {
    MJNotetakerNoteEntity,
    MJNotetakerNoteEntity_INotetakerNoteCitation,
    MJNotetakerRecordingShardEntity,
    MJNotetakerSessionEntity,
    MJNotetakerSessionEntity_INotetakerScratchpadAnchor,
    MJNotetakerSessionParticipantEntity,
    MJNotetakerTemplateEntity,
    MJNotetakerTypeEntity,
    MJTranscriptEntity,
    MJTranscriptionRunEntity,
    MJTranscriptSegmentEntity,
} from '@memberjunction/core-entities';
import type { SpeechDiarizationMethod, SpeechTranscriptSegment } from '@memberjunction/ai';
import type { NotetakerCardCitation } from './notetaker-live-agent-cards';

export const NOTETAKER_SESSION_ENTITY = 'MJ: Notetaker Sessions';
export const NOTETAKER_TYPE_ENTITY = 'MJ: Notetaker Types';
export const NOTETAKER_TEMPLATE_ENTITY = 'MJ: Notetaker Templates';
export const NOTETAKER_PARTICIPANT_ENTITY = 'MJ: Notetaker Session Participants';
export const NOTETAKER_SHARD_ENTITY = 'MJ: Notetaker Recording Shards';
export const NOTETAKER_NOTE_ENTITY = 'MJ: Notetaker Notes';
export const NOTETAKER_TRANSCRIPT_ENTITY = 'MJ: Transcripts';
export const NOTETAKER_TRANSCRIPTION_RUN_ENTITY = 'MJ: Transcription Runs';
export const NOTETAKER_TRANSCRIPT_SEGMENT_ENTITY = 'MJ: Transcript Segments';

/** Error thrown when mandatory disclosure is missing, disallowed, or bot capture is attempted. */
export class NotetakerPolicyError extends Error {
    public readonly Code:
        | 'DISCLOSURE_REQUIRED'
        | 'DISCLOSURE_METHOD_DISALLOWED'
        | 'BOT_JOIN_FORBIDDEN'
        | 'DISABLED_BY_ORG'
        | 'UNAUTHORIZED'
        | 'SHARD_CONFLICT'
        | 'INVALID_STATE';

    constructor(
        code: NotetakerPolicyError['Code'],
        message: string
    ) {
        super(message);
        this.name = 'NotetakerPolicyError';
        this.Code = code;
    }
}

/** Participant descriptor supplied when starting a notetaker session. */
export interface NotetakerInitialParticipant {
    DisplayName: string;
    Email?: string | null;
    UserID?: string | null;
    ParticipantEntityID?: string | null;
    ParticipantRecordID?: string | null;
    Role?: MJNotetakerSessionParticipantEntity['Role'];
    CanRead?: boolean;
}

/** Input to {@link BaseNotetaker.StartSession}. */
export interface StartNotetakerSessionInput {
    /** Optional existing `Preparing` session ID to transition into `Recording`; creates a new session when omitted. */
    SessionID?: string;
    Title?: string | null;
    /** `MJ: Notetaker Types` ID or Code (defaults to `'Standard'`). */
    NotetakerTypeID?: string;
    NotetakerTypeCode?: string;
    TemplateID?: string | null;
    CaptureSurface?: MJNotetakerSessionEntity['CaptureSurface'];
    HostEntityID?: string | null;
    HostRecordID?: string | null;
    CalendarEventLinkID?: string | null;
    /** Mandatory disclosure method — cannot be omitted or disabled by any org setting. */
    DisclosureMethod: MJNotetakerSessionEntity['DisclosureMethod'];
    /** Mandatory exact disclosure notice text posted or confirmed before recording began. */
    DisclosureNoticeText: string;
    /** Mandatory UTC timestamp when disclosure was posted or confirmed. */
    DisclosurePostedAt: Date;
    /** Audio retention posture (defaults to `'Delete After Transcription'`). */
    AudioRetentionPolicy?: MJNotetakerSessionEntity['AudioRetentionPolicy'];
    /** Required when `AudioRetentionPolicy === 'Retain Temporarily'`. */
    AudioDeleteAfterAt?: Date | null;
    /** Initial visibility scope (defaults to `'Private'`). */
    VisibilityScope?: MJNotetakerSessionEntity['VisibilityScope'];
    Participants?: ReadonlyArray<NotetakerInitialParticipant>;
    /** Explicit guard: bot-join capture is out of scope and always refused when `true`. */
    BotJoin?: boolean;
}

/** Input to {@link BaseNotetaker.IngestShard}. */
export interface IngestNotetakerShardInput {
    SessionID: string;
    AudioChannel: MJNotetakerRecordingShardEntity['AudioChannel'];
    /** Raw `MJOPUS1` wire-format bytes. */
    ShardBytes: Uint8Array;
    /** UTC capture timestamp from the recording device (must be `>= DisclosurePostedAt`). */
    RecordedAt: Date;
}

/** Result of {@link BaseNotetaker.IngestShard}. */
export interface IngestNotetakerShardResult {
    ShardID: string;
    ShardIndex: number;
    Sha256: string;
    Deduplicated: boolean;
}

/** Input to {@link BaseNotetaker.AppendScratchpadAnchor}. */
export interface AppendScratchpadAnchorInput {
    SessionID: string;
    /** Human-authored note line appended to `ScratchpadMarkdown`. */
    NoteLine: string;
    /** Recording offset in milliseconds when the user wrote this note. */
    RecordingOffsetMs: number;
    /** Optional explicit UTC timestamp (defaults to `new Date()`). */
    AnchoredAt?: Date;
}

/** One pre-captured user live transcript segment supplied when using the live-transcript finalize fast-path. */
export interface NotetakerPreSuppliedTranscriptSegment {
    /** Segment start offset in milliseconds from recording start. */
    StartMs: number;
    /** Segment end offset in milliseconds from recording start. */
    EndMs: number;
    /** Spoken transcript text captured during the live call. */
    Text: string;
    /** Optional speaker display label (defaults to session owner name). */
    SpeakerLabel?: string | null;
}

/** Optional controls for {@link BaseNotetaker.FinalizeAndTranscribe}. */
export interface FinalizeNotetakerSessionOptions {
    /**
     * Optional pre-captured user transcript segments from a Live Call Agent session.
     * Applied ONLY for mic-only recordings (no `System`/`Mixed` shards); dual-track
     * recordings always run full batch STT and diarization.
     */
    PreSuppliedSegments?: ReadonlyArray<NotetakerPreSuppliedTranscriptSegment>;
}

/** Result of {@link BaseNotetaker.FinalizeAndTranscribe}. */
export interface FinalizeNotetakerSessionResult {
    SessionID: string;
    TranscriptID: string;
    TranscriptionRunID: string;
    SegmentCount: number;
    WordCount: number;
    DurationMs: number;
    DiarizationMethod: MJTranscriptionRunEntity['DiarizationMethod'];
    ShardsPurgedCount: number;
    AudioFileID: string | null;
}

/** Input to {@link BaseNotetaker.GenerateEnhancedNotes}. */
export interface GenerateNotetakerNotesInput {
    SessionID: string;
    TemplateID?: string | null;
    Kind?: MJNotetakerNoteEntity['Kind'];
    Title?: string | null;
    /** Optional Live Call Agent session ID (`MJ: AI Agent Sessions.ID`) whose verified cards enrich notes. */
    LiveAgentSessionID?: string | null;
}

/** Result of {@link BaseNotetaker.GenerateEnhancedNotes}. */
export interface GenerateNotetakerNotesResult {
    NoteID: string;
    VersionNumber: number;
    MarkdownBody: string;
    Citations: MJNotetakerNoteEntity_INotetakerNoteCitation[];
    /** Prioritized Live Call Agent card citations with verified entity links only (when a live session was linked). */
    CardCitations?: NotetakerCardCitation[];
    AIPromptRunID: string | null;
    /** Always equals the session's pre-enhancement `ScratchpadMarkdown` (immutable to AI). */
    ScratchpadPreserved: boolean;
    /** `true` when the transcript exceeded the chunk cap and trailing segments were omitted. */
    TranscriptTruncated: boolean;
}

/** Result of {@link BaseNotetaker.PublishNoteToArtifact}. */
export interface PublishNotetakerNoteResult {
    NoteID: string;
    ArtifactID: string;
    DelegateEntityID: string;
    DelegateRecordID: string;
}

/** Domain context returned by subclass {@link BaseNotetaker.resolveDomainContext} hooks. */
export interface NotetakerDomainContext {
    DomainLabel?: string;
    AdditionalPromptContext?: string;
    ParticipantHints?: ReadonlyArray<{ DisplayName: string; Email?: string | null; Role?: string | null }>;
}

/** Injectable STT adapter used by {@link BaseNotetaker} (defaults to `AISpeechToTextRunner`). */
export interface INotetakerSpeechToTextAdapter {
    TranscribeAudio(params: {
        AudioData: Buffer;
        FileName: string;
        Diarize: boolean;
        SpeakerCountHint?: number;
        LanguageCode?: string;
        ContextUser: UserInfo;
    }): Promise<{
        Success: boolean;
        Transcript: string;
        DurationSeconds?: number;
        Segments?: SpeechTranscriptSegment[];
        DiarizationMethod?: SpeechDiarizationMethod;
        ExecutionLocation?: MJTranscriptionRunEntity['ExecutionLocation'];
        ProviderName?: string;
        AIPromptRunID?: string | null;
        AIModelID?: string | null;
        ErrorMessage?: string;
    }>;
}

/** Injectable LLM enhancement adapter used by {@link BaseNotetaker} (defaults to `AIPromptRunner`). */
export interface INotetakerEnhancementAdapter {
    EnhanceNotes(params: {
        SessionTitle: string;
        TemplateName: string | null;
        TemplateSectionsMarkdown: string;
        TemplatePromptInstructions: string | null;
        ScratchpadMarkdown: string;
        ScratchpadAnchors: ReadonlyArray<MJNotetakerSessionEntity_INotetakerScratchpadAnchor>;
        TranscriptChunks: ReadonlyArray<string>;
        DomainContext: NotetakerDomainContext;
        /** Bounded prompt context section of prioritized Live Call Agent cards (verified links only). */
        LiveCallCardContext?: string | null;
        EnhancementPromptID: string | null;
        ContextUser: UserInfo;
    }): Promise<{
        Success: boolean;
        MarkdownBody: string;
        AIPromptRunID?: string | null;
        ErrorMessage?: string;
    }>;
}

/** Injectable audio storage adapter used when retention policy retains audio beyond transcription. */
export interface INotetakerAudioStorageAdapter {
    StoreRetainedAudio(params: {
        SessionID: string;
        OwnerUserID: string;
        FileName: string;
        WavBytes: Buffer;
        ContextUser: UserInfo;
    }): Promise<{ FileID: string }>;
    /** Optional cleanup invoked if persisting the session fails after uploading retained audio. */
    DeleteRetainedAudio?(fileId: string, contextUser: UserInfo): Promise<void>;
}

/** Injectable Opus decoder factory for headless tests without native libopus bytes. */
export interface INotetakerDependencies {
    Provider?: IMetadataProvider;
    SpeechToText?: INotetakerSpeechToTextAdapter;
    Enhancer?: INotetakerEnhancementAdapter;
    AudioStorage?: INotetakerAudioStorageAdapter;
    DecodeChannelShards?: (
        shards: ReadonlyArray<MJNotetakerRecordingShardEntity>
    ) => Promise<{ Wav: Buffer; DurationMs: number }>;
    Now?: () => Date;
}

export type NotetakerLoadedType = Pick<
    MJNotetakerTypeEntity,
    'ID' | 'Code' | 'Name' | 'DriverClass' | 'EnhancementPromptID' | 'DefaultConfigurationObject'
>;

export type NotetakerLoadedTemplate = Pick<
    MJNotetakerTemplateEntity,
    'ID' | 'Name' | 'ScratchpadPlaceholderMarkdown' | 'PromptInstructions' | 'SectionsJSONObject'
>;

export type NotetakerLoadedSegment = Pick<
    MJTranscriptSegmentEntity,
    'ID' | 'Sequence' | 'StartMs' | 'EndMs' | 'AudioChannel' | 'SpeakerKey' | 'SpeakerLabel' | 'SpeakerUserID' | 'Text'
>;
