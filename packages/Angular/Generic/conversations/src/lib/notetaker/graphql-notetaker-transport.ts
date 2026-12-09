import type { IMetadataProvider, IRemoteOperationProvider, RemoteOpResult } from '@memberjunction/core';
import type { MJNotetakerNoteEntity, MJNotetakerRecordingShardEntity } from '@memberjunction/core-entities';
import { BytesToBase64 } from '@memberjunction/global';
import type {
    BrowserNotetakerDisclosureMethod,
    IBrowserNotetakerTransport,
} from '@memberjunction/realtime-runtime';
import {
    ComputeSha256Hex,
    NOTETAKER_REMOTE_OP_KEYS,
    type NotetakerAppendScratchpadAnchorRequest,
    type NotetakerAppendScratchpadAnchorResponse,
    type NotetakerAttachLiveAgentSessionRequest,
    type NotetakerAttachLiveAgentSessionResponse,
    type NotetakerFinalizeAndTranscribeRequest,
    type NotetakerFinalizeAndTranscribeResponse,
    type NotetakerGenerateEnhancedNotesRequest,
    type NotetakerGenerateEnhancedNotesResponse,
    type NotetakerIngestShardRequest,
    type NotetakerIngestShardResponse,
    type NotetakerPreSuppliedTranscriptSegment,
    type NotetakerPublishNoteToArtifactRequest,
    type NotetakerPublishNoteToArtifactResponse,
    type NotetakerStartSessionRequest,
    type NotetakerStartSessionResponse,
    type SubtleDigestLike,
} from './notetaker-types';

/** Typed error surfaced when any `Notetaker.*` Remote Operation fails or rejects. */
export class NotetakerTransportError extends Error {
    public readonly Code: string;
    public readonly OperationKey: string;

    constructor(code: string, message: string, operationKey: string) {
        super(message);
        this.name = 'NotetakerTransportError';
        this.Code = code;
        this.OperationKey = operationKey;
    }
}

/** Optional configuration hooks for {@link GraphQLNotetakerTransport}. */
export interface GraphQLNotetakerTransportOptions {
    /** Optional Web Crypto subtle implementation (injectable for tests). */
    SubtleCrypto?: SubtleDigestLike;
    /** Optional callback invoked after each shard is uploaded and verified. */
    OnShardUploaded?: (result: NotetakerIngestShardResponse) => void;
    /** Optional callback invoked after each scratchpad anchor is persisted. */
    OnAnchorAppended?: (anchor: NotetakerAppendScratchpadAnchorResponse, noteLine: string) => void;
}

function isRemoteOperationProvider(
    provider: IMetadataProvider | IRemoteOperationProvider | null | undefined,
): provider is IRemoteOperationProvider {
    return Boolean(provider && typeof (provider as Partial<IRemoteOperationProvider>).RouteOperation === 'function');
}

/**
 * Browser-to-server GraphQL transport implementing {@link IBrowserNotetakerTransport} and
 * covering all six `Notetaker.*` server Remote Operations via `GraphQLDataProvider.RouteOperation`.
 *
 * Scoped strictly to the supplied provider (never reaches for global `Metadata.Provider`),
 * encodes `MJOPUS1` shard bytes to Base64 with client-side SHA-256 verification, and translates
 * server failures into {@link NotetakerTransportError}.
 */
export class GraphQLNotetakerTransport implements IBrowserNotetakerTransport {
    private readonly provider: IMetadataProvider | IRemoteOperationProvider;
    private readonly subtleCrypto?: SubtleDigestLike;
    private readonly onShardUploaded?: (result: NotetakerIngestShardResponse) => void;
    private readonly onAnchorAppended?: (anchor: NotetakerAppendScratchpadAnchorResponse, noteLine: string) => void;

    constructor(
        provider: IMetadataProvider | IRemoteOperationProvider,
        options: GraphQLNotetakerTransportOptions = {},
    ) {
        this.provider = provider;
        this.subtleCrypto = options.SubtleCrypto;
        this.onShardUploaded = options.OnShardUploaded;
        this.onAnchorAppended = options.OnAnchorAppended;
    }

    /** Calls `Notetaker.StartSession` (`CaptureSurface: 'Web'`) and returns the new session metadata. */
    public async StartServerSession(input: {
        Title: string;
        NotetakerTypeCode: string;
        TemplateId?: string | null;
        DisclosureMethod: BrowserNotetakerDisclosureMethod;
        DisclosureNoticeText: string;
        DisclosurePostedAtIso: string;
    }): Promise<{ SessionId: string; DisclosurePostedAtIso: string }> {
        const request: NotetakerStartSessionRequest = {
            Title: input.Title,
            NotetakerTypeCode: input.NotetakerTypeCode,
            TemplateID: input.TemplateId ?? null,
            CaptureSurface: 'Web',
            DisclosureMethod: input.DisclosureMethod,
            DisclosureNoticeText: input.DisclosureNoticeText,
            DisclosurePostedAt: input.DisclosurePostedAtIso,
            BotJoin: false,
        };
        const output = await this.invokeRemoteOp<NotetakerStartSessionRequest, NotetakerStartSessionResponse>(
            NOTETAKER_REMOTE_OP_KEYS.START_SESSION,
            request,
        );
        return {
            SessionId: output.SessionID,
            DisclosurePostedAtIso: output.DisclosurePostedAt,
        };
    }

    /**
     * Base64-encodes `MJOPUS1` shard bytes, computes client-side SHA-256 via Web Crypto,
     * invokes `Notetaker.IngestShard`, and verifies the server's returned SHA-256 matches.
     */
    public async UploadShard(input: {
        SessionId: string;
        AudioChannel: MJNotetakerRecordingShardEntity['AudioChannel'];
        ShardIndex: number;
        ShardBytes: Uint8Array;
        RecordedAtIso: string;
    }): Promise<void> {
        const result = await this.IngestShard(input);
        this.onShardUploaded?.(result);
    }

    /** Typed variant of {@link UploadShard} returning the server's {@link NotetakerIngestShardResponse}. */
    public async IngestShard(input: {
        SessionId: string;
        AudioChannel: MJNotetakerRecordingShardEntity['AudioChannel'];
        ShardIndex: number;
        ShardBytes: Uint8Array;
        RecordedAtIso: string;
    }): Promise<NotetakerIngestShardResponse> {
        const localSha256 = await ComputeSha256Hex(input.ShardBytes, this.subtleCrypto);
        const request: NotetakerIngestShardRequest = {
            SessionID: input.SessionId,
            AudioChannel: input.AudioChannel,
            ShardDataBase64: BytesToBase64(input.ShardBytes),
            RecordedAt: input.RecordedAtIso,
        };
        const output = await this.invokeRemoteOp<NotetakerIngestShardRequest, NotetakerIngestShardResponse>(
            NOTETAKER_REMOTE_OP_KEYS.INGEST_SHARD,
            request,
        );
        if (output.Sha256 && output.Sha256.toLowerCase() !== localSha256.toLowerCase()) {
            throw new NotetakerTransportError(
                'SHARD_HASH_MISMATCH',
                `Uploaded shard #${input.ShardIndex} failed integrity verification (expected ${localSha256}, server reported ${output.Sha256}).`,
                NOTETAKER_REMOTE_OP_KEYS.INGEST_SHARD,
            );
        }
        return output;
    }

    /** Calls `Notetaker.AppendScratchpadAnchor` to pin a timestamped scratchpad note line. */
    public async AppendScratchpadAnchor(input: {
        SessionId: string;
        NoteLine: string;
        RecordingOffsetMs: number;
    }): Promise<void> {
        const anchor = await this.AppendScratchpadAnchorWithResult(input);
        this.onAnchorAppended?.(anchor, input.NoteLine);
    }

    /** Typed variant of {@link AppendScratchpadAnchor} returning the persisted anchor metadata. */
    public async AppendScratchpadAnchorWithResult(input: {
        SessionId: string;
        NoteLine: string;
        RecordingOffsetMs: number;
    }): Promise<NotetakerAppendScratchpadAnchorResponse> {
        const request: NotetakerAppendScratchpadAnchorRequest = {
            SessionID: input.SessionId,
            NoteLine: input.NoteLine,
            RecordingOffsetMs: Math.max(0, Math.floor(input.RecordingOffsetMs)),
        };
        return this.invokeRemoteOp<NotetakerAppendScratchpadAnchorRequest, NotetakerAppendScratchpadAnchorResponse>(
            NOTETAKER_REMOTE_OP_KEYS.APPEND_SCRATCHPAD_ANCHOR,
            request,
        );
    }

    /** Calls `Notetaker.AttachLiveAgentSession` to link an owned Live Call Agent session onto a Notetaker session. */
    public async AttachLiveAgentSession(
        sessionId: string,
        liveAgentSessionId: string,
    ): Promise<NotetakerAttachLiveAgentSessionResponse> {
        return this.invokeRemoteOp<NotetakerAttachLiveAgentSessionRequest, NotetakerAttachLiveAgentSessionResponse>(
            NOTETAKER_REMOTE_OP_KEYS.ATTACH_LIVE_AGENT_SESSION,
            { SessionID: sessionId, LiveAgentSessionID: liveAgentSessionId },
        );
    }

    /** Calls `Notetaker.FinalizeAndTranscribe` to assemble shards and run speech-to-text (or persist pre-supplied live segments on mic-only fast-path). */
    public async FinalizeAndTranscribe(
        sessionId: string,
        options?: { PreSuppliedSegments?: ReadonlyArray<NotetakerPreSuppliedTranscriptSegment> },
    ): Promise<NotetakerFinalizeAndTranscribeResponse> {
        const request: NotetakerFinalizeAndTranscribeRequest = {
            SessionID: sessionId,
            ...(options?.PreSuppliedSegments && options.PreSuppliedSegments.length > 0
                ? { PreSuppliedSegments: options.PreSuppliedSegments }
                : {}),
        };
        return this.invokeRemoteOp<NotetakerFinalizeAndTranscribeRequest, NotetakerFinalizeAndTranscribeResponse>(
            NOTETAKER_REMOTE_OP_KEYS.FINALIZE_AND_TRANSCRIBE,
            request,
        );
    }

    /** Calls `Notetaker.GenerateEnhancedNotes` to generate structured notes from transcript + scratchpad. */
    public async GenerateEnhancedNotes(input: {
        SessionID: string;
        TemplateID?: string | null;
        Kind?: MJNotetakerNoteEntity['Kind'];
        Title?: string | null;
        LiveAgentSessionID?: string | null;
    }): Promise<NotetakerGenerateEnhancedNotesResponse> {
        return this.invokeRemoteOp<NotetakerGenerateEnhancedNotesRequest, NotetakerGenerateEnhancedNotesResponse>(
            NOTETAKER_REMOTE_OP_KEYS.GENERATE_ENHANCED_NOTES,
            {
                SessionID: input.SessionID,
                TemplateID: input.TemplateID ?? null,
                Kind: input.Kind,
                Title: input.Title ?? null,
                ...(input.LiveAgentSessionID ? { LiveAgentSessionID: input.LiveAgentSessionID } : {}),
            },
        );
    }

    /** Calls `Notetaker.PublishNoteToArtifact` to publish a note as a permission-delegated MJ Doc Artifact. */
    public async PublishNoteToArtifact(noteId: string): Promise<NotetakerPublishNoteToArtifactResponse> {
        return this.invokeRemoteOp<NotetakerPublishNoteToArtifactRequest, NotetakerPublishNoteToArtifactResponse>(
            NOTETAKER_REMOTE_OP_KEYS.PUBLISH_NOTE_TO_ARTIFACT,
            { NoteID: noteId },
        );
    }

    private async invokeRemoteOp<TInput, TOutput>(operationKey: string, input: TInput): Promise<TOutput> {
        if (!isRemoteOperationProvider(this.provider)) {
            throw new NotetakerTransportError(
                'PROVIDER_UNSUPPORTED',
                `Active data provider does not support Remote Operations ('${operationKey}').`,
                operationKey,
            );
        }

        const result: RemoteOpResult<TOutput> = await this.provider.RouteOperation<TInput, TOutput>(
            operationKey,
            input,
            {},
        );
        if (!result.Success) {
            throw new NotetakerTransportError(
                result.ResultCode ?? 'REMOTE_OP_FAILED',
                result.ErrorMessage ?? `Remote operation '${operationKey}' failed.`,
                operationKey,
            );
        }
        if (result.Output === undefined) {
            throw new NotetakerTransportError(
                'EMPTY_RESPONSE',
                `Remote operation '${operationKey}' returned no output payload.`,
                operationKey,
            );
        }
        return result.Output;
    }
}
