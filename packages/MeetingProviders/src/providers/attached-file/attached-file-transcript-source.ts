import { createHash } from 'crypto';
import { Metadata, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type { MJFileEntity, MJTranscriptEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { FileStorageEngine } from '@memberjunction/storage';
import {
    BaseTranscriptSource,
    type MeetingParticipantInfo,
    type PinnedMeetingInstance,
    type TranscriptFetchPayload,
    type TranscriptMeetingRequest,
    type TranscriptSourceReference,
} from '../../base/base-transcript-source.js';
import type { ResolvedMeetingCredential } from '../../base/meeting-provider-credentials.js';
import { NormalizeTranscriptText } from '../../base/transcript-parsing.js';

const FILES_ENTITY_NAME = 'MJ: Files' as const;
/** Upper bound (10 MiB) on attached transcript file downloads to prevent unbounded memory growth. */
const MAX_ATTACHED_TRANSCRIPT_BYTES = 10 * 1024 * 1024;

/**
 * Attached-file transcript source (`BaseTranscriptSource`) moved into MJ Core.
 *
 * Reads transcripts stored in `MJ: Files` strictly under the requesting `contextUser`'s
 * permissions via `FileStorageEngine` (never bypassing `MJ: Files` ACLs), or normalizes
 * explicitly supplied inline transcript text (`request.InlineContent`) into `MJ: Transcripts`,
 * `MJ: Transcription Runs`, and `MJ: Transcript Segments`.
 */
@RegisterClass(BaseTranscriptSource, 'AttachedFileTranscriptSource')
export class AttachedFileTranscriptSource extends BaseTranscriptSource {
    private readonly metadataProvider?: IMetadataProvider;
    private readonly inlinePayloadsByRef = new Map<string, string>();

    constructor(metadataProvider?: IMetadataProvider) {
        super();
        this.metadataProvider = metadataProvider;
    }

    public override get SourceKey(): string {
        return 'AttachedFileTranscriptSource';
    }

    public override get ProviderDisplayName(): string {
        return 'Attached File';
    }

    public override get RequiresProviderCredentials(): boolean {
        return false;
    }

    public override get TranscriptSourceKind(): MJTranscriptEntity['SourceKind'] {
        return 'FileUpload';
    }

    protected override async FetchMeetingParticipants(
        _request: TranscriptMeetingRequest,
        _credential: ResolvedMeetingCredential,
        _contextUser: UserInfo,
        _pinnedInstance: PinnedMeetingInstance | null
    ): Promise<readonly MeetingParticipantInfo[]> {
        // Attached files never use organization-wide meeting provider credentials;
        // access control is enforced directly by loading MJ: Files as contextUser.
        return [];
    }

    protected override async FindTranscript(
        request: TranscriptMeetingRequest,
        _credential: ResolvedMeetingCredential | null,
        _contextUser: UserInfo,
        _pinnedInstance: PinnedMeetingInstance | null
    ): Promise<TranscriptSourceReference | null> {
        const fileId = request.TranscriptFileID?.trim() || null;
        const inlineContent = request.InlineContent?.trim() || null;

        if (!fileId && !inlineContent) {
            return null;
        }
        // F26: TranscriptFileID and InlineContent are mutually exclusive so inline content can
        // never bypass MJ: Files ACL checks or hijack a canonical file:<id> key.
        if (fileId && inlineContent) {
            throw new Error(
                'TranscriptFileID and InlineContent cannot both be specified in the same attached-transcript request.'
            );
        }

        const externalKey = fileId
            ? `file:${fileId}`
            : `inline:${createHash('sha256').update(request.InlineContent!).digest('hex')}`;

        if (inlineContent) {
            this.inlinePayloadsByRef.set(externalKey, request.InlineContent!);
        }

        return {
            SourceKey: this.SourceKey,
            MeetingProviderID: null,
            ExternalTranscriptKey: externalKey,
            Title: request.Title ?? null,
            Format: request.InlineFormat,
            LanguageCode: request.LanguageCode ?? null,
            ProviderMetadata: fileId ? { fileId } : { source: 'inline' },
        };
    }

    protected override async FetchTranscript(
        reference: TranscriptSourceReference,
        _credential: ResolvedMeetingCredential | null,
        contextUser: UserInfo
    ): Promise<TranscriptFetchPayload> {
        let rawText: string | null = null;
        let contentType = 'text/plain';

        if (reference.ExternalTranscriptKey.startsWith('inline:')) {
            try {
                rawText = this.inlinePayloadsByRef.get(reference.ExternalTranscriptKey) ?? null;
            } finally {
                this.inlinePayloadsByRef.delete(reference.ExternalTranscriptKey);
            }
        } else if (reference.ExternalTranscriptKey.startsWith('file:')) {
            const fileId = reference.ExternalTranscriptKey.slice('file:'.length).trim();
            const loaded = await this.readFromFileStorage(fileId, contextUser);
            rawText = loaded.text;
            if (loaded.contentType) {
                contentType = loaded.contentType;
            }
        }

        if (!rawText || !rawText.trim()) {
            throw new Error(
                `Attached transcript '${reference.ExternalTranscriptKey}' could not be read or is empty.`
            );
        }

        const parsed = NormalizeTranscriptText(rawText, reference.Format);
        return {
            Reference: {
                ...reference,
                Format: parsed.Format,
            },
            Parsed: parsed,
            RawContent: rawText,
            ContentType: parsed.Format === 'vtt' ? 'text/vtt' : contentType,
            LanguageCode: reference.LanguageCode ?? null,
            DurationMs: parsed.DurationMs,
        };
    }

    private async readFromFileStorage(
        fileId: string,
        contextUser: UserInfo
    ): Promise<{ text: string | null; contentType: string | null }> {
        // Load MJ: Files strictly as contextUser so callers cannot read another user's private file.
        const md = this.metadataProvider ?? new Metadata();
        const fileEntity = await md.GetEntityObject<MJFileEntity>(
            FILES_ENTITY_NAME,
            contextUser
        );
        if (!(await fileEntity.Load(fileId))) {
            return { text: null, contentType: null };
        }

        const contentType = fileEntity.ContentType ?? null;
        await FileStorageEngine.Instance.Config(false, contextUser, this.metadataProvider);

        const resolved = await FileStorageEngine.Instance.ResolveFileObject(
            {
                ProviderID: fileEntity.ProviderID,
                ProviderKey: fileEntity.ProviderKey ?? null,
                Name: fileEntity.Name,
            },
            contextUser,
            'Read',
            this.metadataProvider
        );

        // Fail closed when ResolveFileObject cannot authorize a storage account for this file's provider:
        // NEVER fall back to an unrelated default storage account or bypass ResolveFileObject's ACL gates.
        if (!resolved) {
            return { text: null, contentType };
        }

        const bytes = await resolved.Driver.GetObject({ fullPath: resolved.ObjectKey });
        if (!bytes || bytes.byteLength === 0) {
            return { text: null, contentType };
        }
        if (bytes.byteLength > MAX_ATTACHED_TRANSCRIPT_BYTES) {
            throw new Error(
                `Attached transcript file '${fileId}' exceeds maximum supported size (${MAX_ATTACHED_TRANSCRIPT_BYTES} bytes).`
            );
        }
        return { text: new TextDecoder('utf-8').decode(bytes), contentType };
    }
}
