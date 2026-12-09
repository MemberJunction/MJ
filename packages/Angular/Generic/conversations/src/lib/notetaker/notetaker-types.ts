import type {
    MJNotetakerNoteEntity,
    MJNotetakerNoteEntity_INotetakerNoteCitation,
    MJNotetakerRecordingShardEntity,
    MJNotetakerSessionEntity,
    MJNotetakerSessionEntity_INotetakerScratchpadAnchor,
    MJTranscriptionRunEntity,
} from '@memberjunction/core-entities';

/** Stable Remote Operation keys for the Notetaker server capture & lifecycle surface. */
export const NOTETAKER_REMOTE_OP_KEYS = Object.freeze({
    START_SESSION: 'Notetaker.StartSession',
    INGEST_SHARD: 'Notetaker.IngestShard',
    APPEND_SCRATCHPAD_ANCHOR: 'Notetaker.AppendScratchpadAnchor',
    ATTACH_LIVE_AGENT_SESSION: 'Notetaker.AttachLiveAgentSession',
    FINALIZE_AND_TRANSCRIBE: 'Notetaker.FinalizeAndTranscribe',
    GENERATE_ENHANCED_NOTES: 'Notetaker.GenerateEnhancedNotes',
    PUBLISH_NOTE_TO_ARTIFACT: 'Notetaker.PublishNoteToArtifact',
} as const);

/** Entity names used by the Notetaker Studio UI. */
export const NOTETAKER_ENTITY_NAMES = Object.freeze({
    SESSIONS: 'MJ: Notetaker Sessions',
    TEMPLATES: 'MJ: Notetaker Templates',
    NOTES: 'MJ: Notetaker Notes',
    TRANSCRIPTS: 'MJ: Transcripts',
    TRANSCRIPT_SEGMENTS: 'MJ: Transcript Segments',
    AGENT_SESSIONS: 'MJ: AI Agent Sessions',
} as const);

/** Supported non-null disclosure methods derived directly from `MJNotetakerSessionEntity`. */
export type NotetakerDisclosureMethod = NonNullable<MJNotetakerSessionEntity['DisclosureMethod']>;

/** Ordered disclosure methods selectable in the browser capture setup panel. */
export const NOTETAKER_DISCLOSURE_METHODS: readonly NotetakerDisclosureMethod[] = Object.freeze([
    'Spoken Notice Confirmed By Owner',
    'Posted To Meeting',
    'Calendar Invite Notice',
    'In-Person Written Notice',
    'Automated Call Announcement',
]);

/** Default disclosure notice templates keyed by disclosure method. */
export const DEFAULT_NOTETAKER_DISCLOSURE_NOTICE_BY_METHOD: Readonly<Record<NotetakerDisclosureMethod, string>> = Object.freeze({
    'Spoken Notice Confirmed By Owner':
        'I informed all participants verbally that this meeting is being recorded and transcribed for meeting notes.',
    'Posted To Meeting':
        'Notice posted in meeting chat: This meeting is being recorded and transcribed to generate structured meeting notes.',
    'Calendar Invite Notice':
        'Calendar invitation included advance notice that this meeting will be recorded and transcribed for notes.',
    'In-Person Written Notice':
        'Written notice was shared with all in-person attendees prior to starting audio capture and transcription.',
    'Automated Call Announcement':
        'An automated call announcement informed participants that the session is being recorded and transcribed.',
});

/** Ordered note kinds selectable when generating enhanced notes. */
export const NOTETAKER_NOTE_KINDS: readonly MJNotetakerNoteEntity['Kind'][] = Object.freeze([
    'Enhanced',
    'Summary',
    'ActionItems',
    'FollowUpEmail',
    'Custom',
]);

/** Audio capture mode selectable before starting a browser recording session. */
export type NotetakerAudioSourceMode = 'mic-only' | 'mic-and-tab';

/** Active detail view tab inside the post-session Notetaker Studio viewer. */
export type NotetakerStudioDetailTab = 'notes' | 'transcript' | 'scratchpad' | 'call-agent';

/** Active left-pane tab inside the live Notetaker Studio recording workspace. */
export type NotetakerRecordingLeftTab = 'scratchpad' | 'transcript';

/** Display model for one streaming real-time transcript turn shown during live recording. */
export interface NotetakerLiveTranscriptTurn {
    ID: string;
    Role: 'User' | 'Assistant';
    SpeakerLabel: string;
    Text: string;
    TimestampLabel: string;
    /** Recording offset in milliseconds when this turn first arrived. */
    StartMs?: number;
    IsFinal: boolean;
}

/** One pre-captured user live transcript segment sent on the mic-only live-transcript finalize fast-path. */
export interface NotetakerPreSuppliedTranscriptSegment {
    StartMs: number;
    EndMs: number;
    Text: string;
    SpeakerLabel?: string | null;
}

/** Top-level mode of the Notetaker Studio main workspace pane. */
export type NotetakerStudioMode = 'setup' | 'recording' | 'detail';

/** Semantic badge variant for rendering session status pills. */
export type NotetakerStatusBadgeVariant = 'info' | 'warning' | 'success' | 'error' | 'neutral';

/** Live audio level telemetry emitted during active browser capture. */
export interface NotetakerAudioLevelSample {
    /** Normalized RMS level in [0, 1] for the microphone channel. */
    MicLevel: number;
    /** Normalized RMS level in [0, 1] for the browser tab / system channel. */
    SystemLevel: number;
    /** Combined peak level in [0, 1] for a single-bar meter. */
    CombinedLevel: number;
}

/** Wire input for `Notetaker.StartSession`. */
export interface NotetakerStartSessionRequest {
    Title?: string | null;
    NotetakerTypeCode?: string;
    TemplateID?: string | null;
    CaptureSurface?: MJNotetakerSessionEntity['CaptureSurface'];
    DisclosureMethod: NotetakerDisclosureMethod;
    DisclosureNoticeText: string;
    DisclosurePostedAt: string;
    AudioRetentionPolicy?: MJNotetakerSessionEntity['AudioRetentionPolicy'];
    VisibilityScope?: MJNotetakerSessionEntity['VisibilityScope'];
    BotJoin?: boolean;
}

/** Wire output for `Notetaker.StartSession`. */
export interface NotetakerStartSessionResponse {
    SessionID: string;
    OwnerUserID: string;
    Status: MJNotetakerSessionEntity['Status'];
    DisclosureMethod: MJNotetakerSessionEntity['DisclosureMethod'];
    DisclosurePostedAt: string;
    StartedAt: string;
    AudioRetentionPolicy: MJNotetakerSessionEntity['AudioRetentionPolicy'];
    VisibilityScope: MJNotetakerSessionEntity['VisibilityScope'];
}

/** Wire input for `Notetaker.IngestShard`. */
export interface NotetakerIngestShardRequest {
    SessionID: string;
    AudioChannel: MJNotetakerRecordingShardEntity['AudioChannel'];
    ShardDataBase64: string;
    RecordedAt: string;
}

/** Wire output for `Notetaker.IngestShard`. */
export interface NotetakerIngestShardResponse {
    ShardID: string;
    ShardIndex: number;
    Sha256: string;
    Deduplicated: boolean;
}

/** Wire input for `Notetaker.AppendScratchpadAnchor`. */
export interface NotetakerAppendScratchpadAnchorRequest {
    SessionID: string;
    NoteLine: string;
    RecordingOffsetMs: number;
}

/** Wire output for `Notetaker.AppendScratchpadAnchor`. */
export type NotetakerAppendScratchpadAnchorResponse = MJNotetakerSessionEntity_INotetakerScratchpadAnchor;

/** Wire input for `Notetaker.FinalizeAndTranscribe`. */
export interface NotetakerFinalizeAndTranscribeRequest {
    SessionID: string;
    PreSuppliedSegments?: ReadonlyArray<NotetakerPreSuppliedTranscriptSegment>;
}

/** Wire output for `Notetaker.FinalizeAndTranscribe`. */
export interface NotetakerFinalizeAndTranscribeResponse {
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

/** Wire input for `Notetaker.AttachLiveAgentSession`. */
export interface NotetakerAttachLiveAgentSessionRequest {
    SessionID: string;
    LiveAgentSessionID: string;
}

/** Wire output for `Notetaker.AttachLiveAgentSession`. */
export interface NotetakerAttachLiveAgentSessionResponse {
    SessionID: string;
    LiveAgentSessionID: string;
    Attached: boolean;
}

/** Wire input for `Notetaker.GenerateEnhancedNotes`. */
export interface NotetakerGenerateEnhancedNotesRequest {
    SessionID: string;
    TemplateID?: string | null;
    Kind?: MJNotetakerNoteEntity['Kind'];
    Title?: string | null;
    LiveAgentSessionID?: string | null;
}

/** Wire output for `Notetaker.GenerateEnhancedNotes`. */
export interface NotetakerGenerateEnhancedNotesResponse {
    NoteID: string;
    VersionNumber: number;
    MarkdownBody: string;
    Citations: MJNotetakerNoteEntity_INotetakerNoteCitation[];
    AIPromptRunID: string | null;
    ScratchpadPreserved: boolean;
    TranscriptTruncated: boolean;
}

/** Wire input for `Notetaker.PublishNoteToArtifact`. */
export interface NotetakerPublishNoteToArtifactRequest {
    NoteID: string;
}

/** Wire output for `Notetaker.PublishNoteToArtifact`. */
export interface NotetakerPublishNoteToArtifactResponse {
    NoteID: string;
    ArtifactID: string;
    DelegateEntityID: string;
    DelegateRecordID: string;
}

/** Display model for a live or persisted timestamped scratchpad anchor. */
export interface NotetakerScratchpadAnchorDisplay {
    AnchorID: string;
    TimestampMs: number;
    TimestampLabel: string;
    NoteLine: string;
    TranscriptSegmentID: string | null;
}

/** Emitted by `<mj-notetaker-studio>` when the selected session changes. */
export class NotetakerSessionSelectedEventArgs {
    constructor(
        public readonly SessionID: string | null,
        public readonly SessionTitle: string | null = null,
    ) {}
}

/** Emitted by `<mj-notetaker-studio>` when the user clicks to open a published MJ Doc Artifact. */
export class NotetakerArtifactOpenRequestedEventArgs {
    constructor(
        public readonly ArtifactID: string,
        public readonly NoteID: string,
        public readonly Title: string | null = null,
    ) {}
}

/** Emitted by `<mj-notetaker-studio>` whenever active browser recording starts, stops, or updates identity. */
export class NotetakerRecordingStateChangedEventArgs {
    constructor(
        public readonly IsRecording: boolean,
        public readonly SessionID: string | null,
        public readonly Title: string | null,
        public readonly StartedAtMs: number | null,
        public readonly ElapsedMs: number = 0,
    ) {}
}

/** Snapshot emitted by `<mj-notetaker-studio>` whenever high-level studio state changes. */
export class NotetakerStudioStateChangedEventArgs {
    constructor(
        public readonly Mode: NotetakerStudioMode,
        public readonly SelectedSessionID: string | null,
        public readonly SelectedSessionTitle: string | null,
        public readonly SelectedSessionStatus: MJNotetakerSessionEntity['Status'] | null,
        public readonly ActiveDetailTab: NotetakerStudioDetailTab,
        public readonly SessionCount: number,
        public readonly IsRecording: boolean,
        public readonly UploadedShardCount: number,
        public readonly VisibleSessionTitles: readonly string[],
    ) {}
}

/** Minimal Web Crypto subtle digest interface for injectable SHA-256 hashing. */
export interface SubtleDigestLike {
    // case-violation-ok-legacy-back-compat: mirrors Web Crypto SubtleCrypto.digest method signature
    digest(algorithm: string, data: BufferSource): Promise<ArrayBuffer>;
}

/** Computes lowercase hexadecimal SHA-256 of raw bytes via Web Crypto `crypto.subtle.digest`. */
export async function ComputeSha256Hex(
    bytes: Uint8Array,
    subtle: SubtleDigestLike | null = typeof globalThis.crypto !== 'undefined' ? globalThis.crypto.subtle : null,
): Promise<string> {
    if (!subtle) {
        throw new Error('Web Crypto subtle.digest is unavailable in this environment.');
    }
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const digestBuffer = await subtle.digest('SHA-256', copy.buffer);
    const hashBytes = new Uint8Array(digestBuffer);
    let hex = '';
    for (let i = 0; i < hashBytes.length; i++) {
        hex += hashBytes[i].toString(16).padStart(2, '0');
    }
    return hex;
}

/** Formats milliseconds into `MM:SS` or `HH:MM:SS` for timers and transcript timestamps. */
export function FormatNotetakerTimestampMs(ms: number | null | undefined): string {
    if (ms == null || !Number.isFinite(ms) || ms < 0) {
        return '00:00';
    }
    const totalSeconds = Math.floor(ms / 1000);
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    const mm = String(minutes).padStart(2, '0');
    const ss = String(seconds).padStart(2, '0');
    if (hours > 0) {
        return `${String(hours).padStart(2, '0')}:${mm}:${ss}`;
    }
    return `${mm}:${ss}`;
}

/** Formats a recording duration in milliseconds into a compact human label (e.g. `12m 04s`). */
export function FormatNotetakerDurationMs(ms: number | null | undefined): string {
    if (ms == null || !Number.isFinite(ms) || ms <= 0) {
        return '—';
    }
    const totalSeconds = Math.max(1, Math.round(ms / 1000));
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    if (hours > 0) {
        return `${hours}h ${minutes}m`;
    }
    if (minutes > 0) {
        return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
    }
    return `${seconds}s`;
}

/** Maps a `MJ: Notetaker Sessions` status to a semantic badge variant. */
export function ResolveNotetakerStatusBadgeVariant(
    status: MJNotetakerSessionEntity['Status'] | null | undefined,
): NotetakerStatusBadgeVariant {
    switch (status) {
        case 'Recording':
            return 'error';
        case 'Transcribing':
        case 'Enhancing':
            return 'info';
        case 'Paused':
        case 'Preparing':
            return 'warning';
        case 'Completed':
            return 'success';
        case 'Failed':
            return 'error';
        case 'Cancelled':
        default:
            return 'neutral';
    }
}

/** Extracts the single scratchpad line starting at `charOffset` for displaying an anchor. */
export function ExtractScratchpadLineAtOffset(markdown: string | null | undefined, charOffset: number): string {
    if (!markdown) {
        return '';
    }
    const safeOffset = Math.max(0, Math.min(Math.floor(charOffset), markdown.length));
    const nextNewline = markdown.indexOf('\n', safeOffset);
    const end = nextNewline === -1 ? markdown.length : nextNewline;
    return markdown.slice(safeOffset, end).trim();
}

/** Builds sorted display models for persisted `ScratchpadAnchorsJSONObject` entries. */
export function BuildScratchpadAnchorDisplays(
    markdown: string | null | undefined,
    anchors: ReadonlyArray<MJNotetakerSessionEntity_INotetakerScratchpadAnchor> | null | undefined,
): NotetakerScratchpadAnchorDisplay[] {
    if (!Array.isArray(anchors) || anchors.length === 0) {
        return [];
    }
    return [...anchors]
        .sort((a, b) => a.timestampMs - b.timestampMs || a.charOffset - b.charOffset)
        .map((anchor) => ({
            AnchorID: anchor.anchorId,
            TimestampMs: anchor.timestampMs,
            TimestampLabel: FormatNotetakerTimestampMs(anchor.timestampMs),
            NoteLine: ExtractScratchpadLineAtOffset(markdown, anchor.charOffset) || '(Timestamp pinned)',
            TranscriptSegmentID: anchor.transcriptSegmentId ?? null,
        }));
}
