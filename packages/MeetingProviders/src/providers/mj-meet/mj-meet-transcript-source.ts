import {
    Metadata,
    RunView,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import {
    MEETING_PROVIDER_IDS,
    TRANSCRIPT_ENTITY_NAME,
    type MJFileEntity,
    type MJMeetingEntity,
    type MJMeetingProviderEntity,
    type MJTranscriptEntity,
    type MJTranscriptSegmentEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, RegisterClass } from '@memberjunction/global';
import { FileStorageEngine } from '@memberjunction/storage';
import {
    BaseTranscriptSource,
    TranscriptAuthorizationError,
    type MeetingParticipantInfo,
    type PersistedTranscriptResult,
    type PinnedMeetingInstance,
    type TranscriptFetchPayload,
    type TranscriptMeetingRequest,
    type TranscriptRetrievalOptions,
    type TranscriptSourceReference,
} from '../../base/base-transcript-source.js';
import type { ResolvedMeetingCredential } from '../../base/meeting-provider-credentials.js';
import {
    DEFAULT_MAX_RECORDING_FILE_SIZE_BYTES,
    type DownloadedRecordingContent,
    type MeetingRecordingDescriptor,
    type MeetingRecordingMediaKind,
} from '../../base/meeting-recording-types.js';
import {
    NormalizeTranscriptText,
    type ParsedTranscript,
    type ParsedTranscriptSegment,
    type ParsedTranscriptTurn,
} from '../../base/transcript-parsing.js';
import { DefaultTranscriptPersistenceStore } from '../../base/transcript-persistence-store.js';
import { CORE_MEETING_ENTITY_NAME } from './mj-meet-provider.js';

const TRANSCRIPT_SEGMENT_ENTITY_NAME = 'MJ: Transcript Segments' as const;
const FILES_ENTITY_NAME = 'MJ: Files' as const;

/** Maximum transcript segments loaded per MJ Meet transcript retrieval. */
const MAX_TRANSCRIPT_SEGMENTS_LOADED = 20_000; // Covers multi-hour meetings while keeping memory bounded
/** Maximum bytes loaded for a WebVTT captions fallback file (10 MiB). */
const MAX_CAPTIONS_FILE_BYTES = 10 * 1024 * 1024; // Prevents unbounded memory usage on malformed sidecar files
/** Pattern matching `/meet/<JoinCode>` paths in MJ Meet join URLs. */
const JOIN_CODE_PATH_PATTERN = /(?:^|\/)meet\/([A-Za-z0-9]{6,16})(?:[/?#]|$)/i;
/** Standard UUID pattern to distinguish meeting primary keys from JoinCode identifiers. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type CoreMeetingTranscriptSummary = Pick<
    MJMeetingEntity,
    | 'ID'
    | 'Title'
    | 'Status'
    | 'JoinCode'
    | 'TranscriptID'
    | 'CaptionsFileID'
    | 'ConversationID'
    | 'StartedAt'
    | 'EndedAt'
>;

type CoreTranscriptSummary = Pick<
    MJTranscriptEntity,
    'ID' | 'Title' | 'LanguageCode' | 'DurationMs' | 'Status' | 'ActiveTranscriptionRunID'
>;

type CoreTranscriptSegmentRow = Pick<
    MJTranscriptSegmentEntity,
    'Sequence' | 'StartMs' | 'EndMs' | 'SpeakerLabel' | 'SpeakerKey' | 'Text'
>;

/**
 * Native MJ Meet transcript and recording source (`@RegisterClass(BaseTranscriptSource, 'MJMeetTranscriptSource')`).
 *
 * Requires no external OAuth credentials (`RequiresProviderCredentials === false`). Reads Core
 * `MJ: Meetings`, `MJ: Transcripts`, `MJ: Transcript Segments`, and MJ Storage recording/caption
 * files strictly under the requesting `contextUser`'s permissions. Only returns finalized
 * `Status === 'Ready'` transcripts with a populated `ActiveTranscriptionRunID` (returning the
 * native transcript ID directly so partial streaming transcripts are never cached permanently).
 */
@RegisterClass(BaseTranscriptSource, 'MJMeetTranscriptSource')
export class MJMeetTranscriptSource extends BaseTranscriptSource {
    private readonly metadataProvider?: IMetadataProvider;

    constructor(metadataProvider?: IMetadataProvider) {
        super();
        this.metadataProvider = metadataProvider;
    }

    public override get SourceKey(): string {
        return 'MJMeetTranscriptSource';
    }

    public override get ProviderDisplayName(): string {
        return 'MJ Meet';
    }

    public override get RequiresProviderCredentials(): boolean {
        return false;
    }

    public override get TranscriptSourceKind(): MJTranscriptEntity['SourceKind'] {
        return 'LiveKit';
    }

    /**
     * Returns a finalized native `MJ: Transcripts` row directly when `Status === 'Ready'` and
     * `ActiveTranscriptionRunID` is populated (avoiding duplicate copies and stale partial caches).
     * Falls back to `BaseTranscriptSource.RetrieveAndPersist` when only a captions sidecar file
     * exists on a completed meeting without a native transcript.
     */
    public override async RetrieveAndPersist(
        request: TranscriptMeetingRequest,
        provider: MJMeetingProviderEntity | null,
        contextUser: UserInfo,
        options: TranscriptRetrievalOptions = {}
    ): Promise<PersistedTranscriptResult> {
        if (!contextUser || !contextUser.ID?.trim()) {
            throw new TranscriptAuthorizationError(
                'Authenticated contextUser is required to retrieve transcripts.'
            );
        }

        const md = this.resolveMetadataProvider(options.MetadataProvider);
        const requestedHostEntityId = request.HostEntityID?.trim() || null;
        const requestedHostRecordId = request.HostRecordID?.trim() || null;
        if (requestedHostEntityId || requestedHostRecordId) {
            const store = options.PersistenceStore ?? new DefaultTranscriptPersistenceStore(md);
            if (store.VerifyHostRecordReadAccess) {
                await store.VerifyHostRecordReadAccess(
                    requestedHostEntityId,
                    requestedHostRecordId,
                    contextUser
                );
            }
        }

        const meeting = await this.resolveCoreMeeting(request, contextUser, md);
        if (meeting) {
            const readyTranscript = await this.resolveReadyTranscriptForMeeting(meeting, contextUser, md);
            if (readyTranscript && readyTranscript.ActiveTranscriptionRunID) {
                const parsed = await this.loadTranscriptSegments(
                    readyTranscript.ID,
                    readyTranscript.ActiveTranscriptionRunID,
                    contextUser,
                    md
                );
                if (parsed) {
                    const key = buildNativeTranscriptDedupeKey(
                        meeting.ID,
                        readyTranscript.ID,
                        readyTranscript.ActiveTranscriptionRunID
                    );
                    return {
                        Status: 'Ready',
                        TranscriptID: readyTranscript.ID,
                        TranscriptionRunID: readyTranscript.ActiveTranscriptionRunID,
                        MeetingProviderID: MEETING_PROVIDER_IDS.MJ_MEET,
                        ExternalTranscriptKey: key,
                        CredentialMode: 'LocalFile',
                        Deduplicated: true,
                        SegmentCount: parsed.Segments.length,
                        WordCount: parsed.WordCount,
                        DurationMs: parsed.DurationMs ?? readyTranscript.DurationMs ?? null,
                        Speakers: parsed.Speakers,
                        PlainText: parsed.PlainText,
                        Attempts: 1,
                        Message: `Returned native MJ Meet transcript '${readyTranscript.ID}' (run '${readyTranscript.ActiveTranscriptionRunID}').`,
                    };
                }
            }
        }

        return super.RetrieveAndPersist(request, provider, contextUser, options);
    }

    protected override async FetchMeetingParticipants(
        _request: TranscriptMeetingRequest,
        _credential: ResolvedMeetingCredential,
        _contextUser: UserInfo,
        _pinnedInstance: PinnedMeetingInstance | null
    ): Promise<readonly MeetingParticipantInfo[]> {
        // Native MJ Meet never uses shared external org credentials; all reads execute as contextUser
        // under Core MJ: Meetings / MJ: Transcripts / MJ: Files RLS policies.
        return [];
    }

    protected override async FindTranscript(
        request: TranscriptMeetingRequest,
        _credential: ResolvedMeetingCredential | null,
        contextUser: UserInfo,
        _pinnedInstance: PinnedMeetingInstance | null,
        metadataProvider?: IMetadataProvider
    ): Promise<TranscriptSourceReference | null> {
        const md = this.resolveMetadataProvider(metadataProvider);
        const meeting = await this.resolveCoreMeeting(request, contextUser, md);
        if (!meeting) {
            return null;
        }

        const transcript = await this.resolveReadyTranscriptForMeeting(meeting, contextUser, md);
        if (transcript && transcript.ActiveTranscriptionRunID) {
            return {
                SourceKey: this.SourceKey,
                MeetingProviderID: MEETING_PROVIDER_IDS.MJ_MEET,
                ExternalTranscriptKey: buildNativeTranscriptDedupeKey(
                    meeting.ID,
                    transcript.ID,
                    transcript.ActiveTranscriptionRunID
                ),
                ExternalMeetingID: meeting.ID,
                Title: transcript.Title || meeting.Title || request.Title || null,
                Format: 'json',
                LanguageCode: transcript.LanguageCode ?? request.LanguageCode ?? null,
                DurationMs: transcript.DurationMs ?? null,
                RecordedAtISO: meeting.StartedAt ? new Date(meeting.StartedAt).toISOString() : null,
                ProviderMetadata: {
                    meetingId: meeting.ID,
                    transcriptId: transcript.ID,
                    activeRunId: transcript.ActiveTranscriptionRunID,
                    captionsFileId: meeting.CaptionsFileID ?? null,
                },
            };
        }

        // Do not fall back to partial WebVTT captions if a native transcript is still in-flight or failed,
        // or while the meeting is still Live.
        if (meeting.TranscriptID || meeting.Status === 'Live') {
            return null;
        }

        if (meeting.CaptionsFileID) {
            return {
                SourceKey: this.SourceKey,
                MeetingProviderID: MEETING_PROVIDER_IDS.MJ_MEET,
                ExternalTranscriptKey: `mj-meet:${meeting.ID}:captions:${meeting.CaptionsFileID}`,
                ExternalMeetingID: meeting.ID,
                Title: meeting.Title || request.Title || null,
                Format: 'vtt',
                LanguageCode: request.LanguageCode ?? null,
                RecordedAtISO: meeting.StartedAt ? new Date(meeting.StartedAt).toISOString() : null,
                ProviderMetadata: {
                    meetingId: meeting.ID,
                    transcriptId: null,
                    captionsFileId: meeting.CaptionsFileID,
                },
            };
        }

        return null;
    }

    protected override async FetchTranscript(
        reference: TranscriptSourceReference,
        _credential: ResolvedMeetingCredential | null,
        contextUser: UserInfo,
        metadataProvider?: IMetadataProvider
    ): Promise<TranscriptFetchPayload> {
        const md = this.resolveMetadataProvider(metadataProvider);
        const transcriptId =
            typeof reference.ProviderMetadata?.transcriptId === 'string'
                ? reference.ProviderMetadata.transcriptId
                : null;
        const activeRunId =
            typeof reference.ProviderMetadata?.activeRunId === 'string'
                ? reference.ProviderMetadata.activeRunId
                : null;
        const captionsFileId =
            typeof reference.ProviderMetadata?.captionsFileId === 'string'
                ? reference.ProviderMetadata.captionsFileId
                : null;

        if (transcriptId && activeRunId) {
            const parsedFromSegments = await this.loadTranscriptSegments(
                transcriptId,
                activeRunId,
                contextUser,
                md
            );
            if (parsedFromSegments) {
                return {
                    Reference: { ...reference, Format: 'json' },
                    Parsed: parsedFromSegments,
                    RawContent: parsedFromSegments.PlainText,
                    ContentType: 'application/json',
                    LanguageCode: reference.LanguageCode ?? null,
                    DurationMs: parsedFromSegments.DurationMs ?? reference.DurationMs ?? null,
                };
            }
        }

        if (captionsFileId) {
            const rawVtt = await this.readFileTextFromStorage(captionsFileId, contextUser, md);
            if (rawVtt && rawVtt.trim().length > 0) {
                const parsed = NormalizeTranscriptText(rawVtt, 'vtt');
                return {
                    Reference: { ...reference, Format: parsed.Format },
                    Parsed: parsed,
                    RawContent: rawVtt,
                    ContentType: 'text/vtt',
                    LanguageCode: reference.LanguageCode ?? null,
                    DurationMs: parsed.DurationMs,
                };
            }
        }

        throw new Error(
            `MJ Meet transcript '${reference.ExternalTranscriptKey}' has no readable segments or captions file.`
        );
    }

    /**
     * Lists MJ Storage recording and caption descriptors for a Core MJ Meet record, resolving
     * pre-authenticated download URLs strictly under `contextUser` permissions.
     */
    public override async FetchRecordingCatalog(
        request: TranscriptMeetingRequest,
        _credential: ResolvedMeetingCredential | null,
        contextUser: UserInfo,
        _pinnedInstance?: PinnedMeetingInstance | null,
        metadataProvider?: IMetadataProvider
    ): Promise<MeetingRecordingDescriptor[]> {
        const md = this.resolveMetadataProvider(metadataProvider);
        const meeting = await this.resolveCoreMeeting(request, contextUser, md);
        if (!meeting) {
            return [];
        }

        const fileIds = this.collectMeetingFileIds(meeting);
        if (fileIds.length === 0) {
            return [];
        }

        const descriptors: MeetingRecordingDescriptor[] = [];
        for (const fileId of fileIds) {
            const descriptor = await this.buildRecordingDescriptorForFile(fileId, meeting, contextUser, md);
            if (descriptor) {
                descriptors.push(descriptor);
            }
        }
        return descriptors;
    }

    /**
     * Downloads raw binary bytes for an MJ Storage recording descriptor strictly as `contextUser`.
     */
    public override async DownloadRecordingContent(
        descriptor: MeetingRecordingDescriptor,
        _credential: ResolvedMeetingCredential | null,
        contextUser: UserInfo,
        maxBytes: number = DEFAULT_MAX_RECORDING_FILE_SIZE_BYTES,
        metadataProvider?: IMetadataProvider
    ): Promise<DownloadedRecordingContent> {
        const md = this.resolveMetadataProvider(metadataProvider);
        const fileId =
            typeof descriptor.ProviderMetadata?.mjFileId === 'string'
                ? descriptor.ProviderMetadata.mjFileId
                : descriptor.ProviderRecordingID;

        const fileEntity = await md.GetEntityObject<MJFileEntity>(FILES_ENTITY_NAME, contextUser);
        if (!(await fileEntity.Load(fileId))) {
            throw new Error(`MJ Meet recording file '${fileId}' was not found or is not accessible.`);
        }

        await FileStorageEngine.Instance.Config(false, contextUser, md);
        const resolved = await FileStorageEngine.Instance.ResolveFileObject(
            {
                ProviderID: fileEntity.ProviderID,
                ProviderKey: fileEntity.ProviderKey ?? null,
                Name: fileEntity.Name,
            },
            contextUser,
            'Read',
            md
        );
        if (!resolved) {
            throw new Error(`Storage authorization denied for MJ Meet recording file '${fileId}'.`);
        }

        const bytes = await resolved.Driver.GetObject({ fullPath: resolved.ObjectKey });
        if (!bytes || bytes.byteLength === 0) {
            throw new Error(`MJ Meet recording file '${fileId}' is empty.`);
        }
        if (bytes.byteLength > maxBytes) {
            throw new Error(
                `MJ Meet recording file '${fileId}' (${bytes.byteLength} bytes) exceeds limit (${maxBytes} bytes).`
            );
        }
        const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
        return {
            Buffer: buffer,
            MimeType: fileEntity.ContentType || descriptor.MimeType || 'application/octet-stream',
            SizeBytes: buffer.byteLength,
        };
    }

    private resolveMetadataProvider(override?: IMetadataProvider): IMetadataProvider {
        return override ?? this.metadataProvider ?? Metadata.Provider;
    }

    private async resolveCoreMeeting(
        request: TranscriptMeetingRequest,
        contextUser: UserInfo,
        md: IMetadataProvider
    ): Promise<CoreMeetingTranscriptSummary | null> {
        const rv = RunView.FromMetadataProvider(md);
        const externalId = request.ExternalMeetingID?.trim() || null;
        const joinCodeFromUrl = extractJoinCodeFromUrl(request.JoinUrl);

        let filter: string | null = null;
        if (externalId && UUID_PATTERN.test(externalId)) {
            filter = `ID = '${EscapeSQLString(externalId)}'`;
        } else if (externalId) {
            filter = `JoinCode = '${EscapeSQLString(externalId.toUpperCase())}'`;
        } else if (joinCodeFromUrl) {
            filter = `JoinCode = '${EscapeSQLString(joinCodeFromUrl.toUpperCase())}'`;
        }

        if (!filter) {
            return null;
        }

        const res = await rv.RunView<CoreMeetingTranscriptSummary>(
            {
                EntityName: CORE_MEETING_ENTITY_NAME,
                ExtraFilter: filter,
                Fields: [
                    'ID',
                    'Title',
                    'Status',
                    'JoinCode',
                    'TranscriptID',
                    'CaptionsFileID',
                    'ConversationID',
                    'StartedAt',
                    'EndedAt',
                ],
                MaxRows: 1,
                ResultType: 'simple',
            },
            contextUser
        );
        if (!res.Success || res.Results.length === 0) {
            return null;
        }
        return res.Results[0];
    }

    private async resolveReadyTranscriptForMeeting(
        meeting: CoreMeetingTranscriptSummary,
        contextUser: UserInfo,
        md: IMetadataProvider
    ): Promise<CoreTranscriptSummary | null> {
        const rv = RunView.FromMetadataProvider(md);
        const readyClause = "Status = 'Ready' AND ActiveTranscriptionRunID IS NOT NULL";
        let filter: string;

        if (meeting.TranscriptID) {
            filter = `ID = '${EscapeSQLString(meeting.TranscriptID)}' AND ${readyClause}`;
        } else {
            const meetingsEntity =
                typeof md?.EntityByName === 'function'
                    ? md.EntityByName(CORE_MEETING_ENTITY_NAME)
                    : undefined;
            const hostEntityClause = meetingsEntity?.ID
                ? `HostEntityID = '${EscapeSQLString(meetingsEntity.ID)}' AND `
                : '';
            filter = `${hostEntityClause}HostRecordID = '${EscapeSQLString(meeting.ID)}' AND ${readyClause}`;
        }

        const res = await rv.RunView<CoreTranscriptSummary>(
            {
                EntityName: TRANSCRIPT_ENTITY_NAME,
                ExtraFilter: filter,
                OrderBy: '__mj_CreatedAt DESC',
                Fields: ['ID', 'Title', 'LanguageCode', 'DurationMs', 'Status', 'ActiveTranscriptionRunID'],
                MaxRows: 1,
                ResultType: 'simple',
            },
            contextUser
        );
        if (!res.Success || res.Results.length === 0) {
            return null;
        }

        const candidate = res.Results[0];
        if (candidate.Status !== 'Ready' || !candidate.ActiveTranscriptionRunID?.trim()) {
            return null;
        }
        return candidate;
    }

    private async loadTranscriptSegments(
        transcriptId: string,
        activeRunId: string | null,
        contextUser: UserInfo,
        md: IMetadataProvider
    ): Promise<ParsedTranscript | null> {
        const rv = RunView.FromMetadataProvider(md);
        const runClause = activeRunId
            ? ` AND TranscriptionRunID = '${EscapeSQLString(activeRunId)}'`
            : '';
        const res = await rv.RunView<CoreTranscriptSegmentRow>(
            {
                EntityName: TRANSCRIPT_SEGMENT_ENTITY_NAME,
                ExtraFilter: `TranscriptID = '${EscapeSQLString(transcriptId)}'${runClause}`,
                OrderBy: 'Sequence ASC',
                Fields: ['Sequence', 'StartMs', 'EndMs', 'SpeakerLabel', 'SpeakerKey', 'Text'],
                MaxRows: MAX_TRANSCRIPT_SEGMENTS_LOADED,
                ResultType: 'simple',
            },
            contextUser
        );
        if (!res.Success || res.Results.length === 0) {
            return null;
        }

        const segments: ParsedTranscriptSegment[] = [];
        const turns: ParsedTranscriptTurn[] = [];
        const speakers = new Set<string>();
        let maxEndMs = 0;
        let wordCount = 0;

        for (let i = 0; i < res.Results.length; i++) {
            const row = res.Results[i];
            const text = (row.Text ?? '').trim();
            if (!text) {
                continue;
            }
            const speaker = row.SpeakerLabel?.trim() || null;
            const speakerKey = row.SpeakerKey?.trim() || null;
            if (speaker) {
                speakers.add(speaker);
            }
            const startMs = Math.max(0, Number(row.StartMs ?? 0));
            const endMs = Math.max(startMs, Number(row.EndMs ?? startMs));
            if (endMs > maxEndMs) {
                maxEndMs = endMs;
            }
            wordCount += text.split(/\s+/).filter(Boolean).length;
            segments.push({
                Sequence: typeof row.Sequence === 'number' ? row.Sequence : i,
                StartMs: startMs,
                EndMs: endMs,
                Speaker: speaker,
                SpeakerKey: speakerKey,
                Text: text,
            });
            turns.push({ Speaker: speaker, Text: text });
        }

        if (segments.length === 0) {
            return null;
        }

        const plainText = segments
            .map((s) => (s.Speaker ? `${s.Speaker}: ${s.Text}` : s.Text))
            .join('\n');

        return {
            Format: 'text',
            Segments: segments,
            Turns: turns,
            PlainText: plainText,
            WordCount: wordCount,
            DurationMs: maxEndMs > 0 ? maxEndMs : null,
            Speakers: [...speakers],
        };
    }

    private async readFileTextFromStorage(
        fileId: string,
        contextUser: UserInfo,
        md: IMetadataProvider
    ): Promise<string | null> {
        const fileEntity = await md.GetEntityObject<MJFileEntity>(FILES_ENTITY_NAME, contextUser);
        if (!(await fileEntity.Load(fileId))) {
            return null;
        }
        await FileStorageEngine.Instance.Config(false, contextUser, md);
        const resolved = await FileStorageEngine.Instance.ResolveFileObject(
            {
                ProviderID: fileEntity.ProviderID,
                ProviderKey: fileEntity.ProviderKey ?? null,
                Name: fileEntity.Name,
            },
            contextUser,
            'Read',
            md
        );
        if (!resolved) {
            return null;
        }
        const bytes = await resolved.Driver.GetObject({ fullPath: resolved.ObjectKey });
        if (!bytes || bytes.byteLength === 0) {
            return null;
        }
        if (bytes.byteLength > MAX_CAPTIONS_FILE_BYTES) {
            throw new Error(
                `MJ Meet captions file '${fileId}' exceeds maximum supported size (${MAX_CAPTIONS_FILE_BYTES} bytes).`
            );
        }
        return new TextDecoder('utf-8').decode(bytes);
    }

    private collectMeetingFileIds(meeting: CoreMeetingTranscriptSummary): string[] {
        const ids: string[] = [];
        if (meeting.CaptionsFileID) {
            ids.push(meeting.CaptionsFileID);
        }
        return ids;
    }

    private async buildRecordingDescriptorForFile(
        fileId: string,
        meeting: CoreMeetingTranscriptSummary,
        contextUser: UserInfo,
        md: IMetadataProvider
    ): Promise<MeetingRecordingDescriptor | null> {
        const fileEntity = await md.GetEntityObject<MJFileEntity>(FILES_ENTITY_NAME, contextUser);
        if (!(await fileEntity.Load(fileId))) {
            return null;
        }
        await FileStorageEngine.Instance.Config(false, contextUser, md);
        const resolved = await FileStorageEngine.Instance.ResolveFileObject(
            {
                ProviderID: fileEntity.ProviderID,
                ProviderKey: fileEntity.ProviderKey ?? null,
                Name: fileEntity.Name,
            },
            contextUser,
            'Read',
            md
        );
        if (!resolved) {
            return null;
        }

        const downloadUrl = await resolved.Driver.CreatePreAuthDownloadUrl(resolved.ObjectKey);
        const mimeType = fileEntity.ContentType || 'application/octet-stream';
        const mediaKind = classifyMediaKind(mimeType, fileEntity.Name);
        const fileExtension = extractExtension(fileEntity.Name, mediaKind);

        return {
            ProviderRecordingID: fileEntity.ID,
            MediaKind: mediaKind,
            RecordingType: mediaKind === 'transcript' ? 'captions_vtt' : `mj_storage_${mediaKind}`,
            FileExtension: fileExtension,
            MimeType: mimeType,
            DownloadUrl: downloadUrl,
            RecordingStart: meeting.StartedAt ? new Date(meeting.StartedAt).toISOString() : undefined,
            RecordingEnd: meeting.EndedAt ? new Date(meeting.EndedAt).toISOString() : undefined,
            ProviderMetadata: {
                mjFileId: fileEntity.ID,
                meetingId: meeting.ID,
                storageObjectKey: resolved.ObjectKey,
            },
        };
    }
}

function buildNativeTranscriptDedupeKey(
    meetingId: string,
    transcriptId: string,
    activeRunId: string
): string {
    return `mj-meet:${meetingId}:transcript:${transcriptId}:run:${activeRunId}`;
}

function extractJoinCodeFromUrl(joinUrl: string | null | undefined): string | null {
    if (!joinUrl) {
        return null;
    }
    const match = joinUrl.trim().match(JOIN_CODE_PATH_PATTERN);
    return match ? match[1] : null;
}

function classifyMediaKind(mimeType: string, fileName: string): MeetingRecordingMediaKind {
    const lowerMime = mimeType.toLowerCase();
    const lowerName = fileName.toLowerCase();
    if (lowerMime.startsWith('video/') || lowerName.endsWith('.mp4') || lowerName.endsWith('.webm')) {
        return 'video';
    }
    if (lowerMime.startsWith('audio/') || lowerName.endsWith('.m4a') || lowerName.endsWith('.mp3') || lowerName.endsWith('.wav')) {
        return 'audio';
    }
    return 'transcript';
}

function extractExtension(fileName: string, kind: MeetingRecordingMediaKind): string {
    const dotIndex = fileName.lastIndexOf('.');
    if (dotIndex > 0 && dotIndex < fileName.length - 1) {
        return fileName.slice(dotIndex + 1).toLowerCase();
    }
    if (kind === 'video') return 'mp4';
    if (kind === 'audio') return 'm4a';
    return 'vtt';
}
