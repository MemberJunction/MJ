import { createHash, randomUUID } from 'node:crypto';
import { IMetadataProvider, LogError, Metadata, RunView, UserInfo, WellKnownUserSource } from '@memberjunction/core';
import {
    MJNotetakerNoteEntity, MJNotetakerRecordingShardEntity, MJNotetakerSessionEntity,
    MJNotetakerSessionEntity_INotetakerScratchpadAnchor, MJNotetakerSessionParticipantEntity,
    MJTranscriptEntity, MJTranscriptionRunEntity, MJTranscriptSegmentEntity,
} from '@memberjunction/core-entities';
import { ComputeNotetakerFailedShardRetentionUntil, PurgeSessionRecordingShards } from './NotetakerAudioRetentionService';
import { ParseRecordingShard, RECORDING_SAMPLE_RATE } from '@memberjunction/ai-core-plus';
import { SpeechTranscriptSegment } from '@memberjunction/ai';
import { Base64ToBytes, BytesToBase64, EscapeSQLString, IsValidUUID, MJGlobal, UUIDsEqual } from '@memberjunction/global';
import { AssembleOpusRecordingPcm, CreateLibopusDecoder, MAX_ASSEMBLY_SHARDS } from '../realtime/realtime-recording-opus-assembly';
import {
    BuildLeaseReleaseSaveOptions, ClaimNotetakerSessionLease, ClearNotetakerLease,
    IsNotetakerLeaseStale, ReadNotetakerLease, RenewNotetakerSessionLease,
} from './notetaker-lease';
import { IsSilentPcm16Wav, MixPcm16Wavs } from './notetaker-audio';
import {
    AttachNotetakerLiveAgentSession, ResolveNotetakerCardEnhancementContext,
    type AttachNotetakerLiveAgentSessionInput, type AttachNotetakerLiveAgentSessionResult,
} from './notetaker-live-agent-cards';
import { AssembleLiveTranscriptFastPath, NormalizePreSuppliedNotetakerSegments } from './notetaker-live-transcript-fastpath';
import {
    AssembledNotetakerSegment, BuildDefaultNotetakerCitations, ChunkNotetakerTranscriptBounded,
    CreateDefaultNotetakerAudioStorageAdapter, CreateDefaultNotetakerEnhancementAdapter,
    CreateDefaultNotetakerSttAdapter, FindNearestNotetakerSegment, FormatNotetakerMs,
    FormatNotetakerTemplateSections, LoadNotetakerTypeRecord, MapSttSegmentsForChannel,
    PersistAssembledNotetakerTranscript, PersistVersionedNotetakerNote,
    PublishNotetakerNoteToArtifactRecord, RedactNotetakerEmails, RestoreNotetakerEmails,
} from './notetaker-helpers';
import {
    LoadOwnedNotetakerSession, LoadReadableNotetakerTemplate, MAX_NOTETAKER_DISCLOSURE_PAST_AGE_MS,
    MAX_NOTETAKER_SHARD_PAST_AGE_MS, PersistInitialNotetakerParticipants, ValidateAndBoundNotetakerTimestamp,
    ValidateInitialNotetakerParticipants, ValidateNotetakerAudioDeleteAfterAt,
    VerifyNotetakerCallerCanReadCalendarEventLink, VerifyNotetakerCallerCanReadHostRecord,
} from './notetaker-validation';
import {
    AppendScratchpadAnchorInput, FinalizeNotetakerSessionOptions, FinalizeNotetakerSessionResult,
    GenerateNotetakerNotesInput, GenerateNotetakerNotesResult, INotetakerDependencies,
    IngestNotetakerShardInput, IngestNotetakerShardResult, NOTETAKER_NOTE_ENTITY,
    NOTETAKER_PARTICIPANT_ENTITY, NOTETAKER_SESSION_ENTITY, NOTETAKER_SHARD_ENTITY,
    NOTETAKER_TRANSCRIPTION_RUN_ENTITY, NOTETAKER_TRANSCRIPT_ENTITY,
    NOTETAKER_TRANSCRIPT_SEGMENT_ENTITY, NOTETAKER_TYPE_ENTITY, NotetakerDomainContext,
    NotetakerLoadedSegment, NotetakerPolicyError,
    PublishNotetakerNoteResult, StartNotetakerSessionInput,
} from './notetaker-types';

/** Maximum characters per transcript enhancement chunk (~6k tokens) to stay safely inside LLM context windows. */
const DEFAULT_MAX_TRANSCRIPT_CHUNK_CHARS = 24_000;
/** Hard upper bound on transcript chunks processed per note enhancement pass to bound LLM cost and latency. */
const DEFAULT_MAX_TRANSCRIPT_CHUNKS = 10;
/** Maximum persisted Markdown body size (~200 KB) written to `MJ: Notetaker Notes.MarkdownBody`. */
const DEFAULT_MAX_NOTE_BODY_CHARS = 200_000;
/** Default temporary audio retention window (7 days) when caller picks `Retain Temporarily` without an explicit expiry. */
const DEFAULT_TEMP_AUDIO_RETENTION_DAYS = 7;
/** Ordered audio channels loaded per-channel to avoid cross-channel truncation (`ADV-1`). */
const NOTETAKER_AUDIO_CHANNELS: readonly MJNotetakerRecordingShardEntity['AudioChannel'][] = ['Mic', 'System', 'Mixed'];
/** Upper row cap for loading a single transcription run's finalized `MJ: Transcript Segments`. */
const MAX_SEGMENT_QUERY_ROWS = 10_000;
/** Stale threshold (2 hours, aligned with retention janitor) after which an orphaned `Transcribing` lease may be reclaimed (`ADV-17`/`ADV-23`). */
const STALE_TRANSCRIBING_RECLAIM_MS = 2 * 60 * 60 * 1000;
/** Stale threshold (15 minutes) for an active `Enhancing` lease before another worker may reclaim enhancement (`ADV-5`). */
const STALE_ENHANCING_RECLAIM_MS = 15 * 60 * 1000;

/**
 * Horizontal abstract base class for MemberJunction Notetaker plugins (Master Plan §8).
 *
 * Owns the entire shared lifecycle:
 * - Mandatory disclosure enforcement & bot-join refusal (`StartSession`)
 * - `MJOPUS1` dual-track shard ingestion with SHA-256 idempotency (`IngestShard`)
 * - Immutable human scratchpad anchor appending (`AppendScratchpadAnchor`)
 * - Dual-track Opus assembly (`Mic` -> `SpeakerUserID = OwnerUserID`, `System` -> diarized),
 *   normalized `Transcript` / `TranscriptionRun` / `TranscriptSegment` persistence, and
 *   default immediate shard purge (`FinalizeAndTranscribe`)
 * - Email-redacted, bounded-chunk, scratchpad-anchored note enhancement (`GenerateEnhancedNotes`)
 * - MJ Doc publishing with `NotetakerArtifactPermissionDelegate` (`PublishNoteToArtifact`)
 *
 * Subclasses (`StandardNotetaker` in MJ Core, `TaskMeetingNotetaker` in `bizapps-tasks`, and
 * future vertical plugins) override only the narrow protected domain hooks.
 */
export abstract class BaseNotetaker {
    protected readonly deps: INotetakerDependencies;

    constructor(deps: INotetakerDependencies = {}) {
        this.deps = deps;
    }

    /** Resolves a registered {@link BaseNotetaker} plugin by its `NotetakerType.DriverClass` key. */
    public static ResolveDriver(driverClass: string, deps?: INotetakerDependencies): BaseNotetaker {
        const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseNotetaker>(
            BaseNotetaker,
            driverClass,
            deps
        );
        if (!instance) {
            throw new Error(`No BaseNotetaker driver registered under DriverClass '${driverClass}'.`);
        }
        return instance;
    }

    /**
     * Starts a notetaker capture session after enforcing mandatory disclosure and refusing bot-join.
     * No organization setting can bypass disclosure.
     */
    public async StartSession(
        input: StartNotetakerSessionInput,
        contextUser: UserInfo
    ): Promise<MJNotetakerSessionEntity> {
        if (input.BotJoin === true) {
            throw new NotetakerPolicyError(
                'BOT_JOIN_FORBIDDEN',
                'Bot-join capture is not supported by Notetaker; use device capture or platform transcript retrieval.'
            );
        }

        if (!input.DisclosureMethod) {
            throw new NotetakerPolicyError(
                'DISCLOSURE_REQUIRED',
                'Mandatory disclosure method is required before starting capture.'
            );
        }
        const noticeText = (input.DisclosureNoticeText ?? '').trim();
        if (!noticeText) {
            throw new NotetakerPolicyError(
                'DISCLOSURE_REQUIRED',
                'Mandatory disclosure notice text is required before starting capture.'
            );
        }
        if (!(input.DisclosurePostedAt instanceof Date) || Number.isNaN(input.DisclosurePostedAt.getTime())) {
            throw new NotetakerPolicyError(
                'DISCLOSURE_REQUIRED',
                'A valid UTC DisclosurePostedAt timestamp is required before starting capture.'
            );
        }
        const serverNow = this.now();
        const boundedDisclosurePostedAt = ValidateAndBoundNotetakerTimestamp(
            input.DisclosurePostedAt,
            serverNow,
            MAX_NOTETAKER_DISCLOSURE_PAST_AGE_MS,
            'DisclosurePostedAt'
        );

        const provider = this.provider;
        const systemUser = await this.resolveSystemUser(provider, contextUser);
        const notetakerType = await LoadNotetakerTypeRecord(provider, input.NotetakerTypeID, input.NotetakerTypeCode, systemUser);

        // Enforce org-level allowedDisclosureMethods from server-owned NotetakerType.DefaultConfiguration
        const allowedMethods = notetakerType.DefaultConfigurationObject?.allowedDisclosureMethods;
        if (Array.isArray(allowedMethods) && allowedMethods.length > 0 && !allowedMethods.includes(input.DisclosureMethod)) {
            throw new NotetakerPolicyError(
                'DISCLOSURE_METHOD_DISALLOWED',
                `Disclosure method '${input.DisclosureMethod}' is not permitted by NotetakerType '${notetakerType.Code}'.`
            );
        }

        const retentionPolicy = input.AudioRetentionPolicy ?? 'Delete After Transcription';
        let audioDeleteAfterAt: Date | null = input.AudioDeleteAfterAt ?? null;
        if (retentionPolicy === 'Retain Temporarily') {
            audioDeleteAfterAt = audioDeleteAfterAt
                ? ValidateNotetakerAudioDeleteAfterAt(audioDeleteAfterAt, serverNow)
                : new Date(serverNow.getTime() + DEFAULT_TEMP_AUDIO_RETENTION_DAYS * 24 * 60 * 60 * 1000);
        } else {
            audioDeleteAfterAt = null;
        }

        const requestedTemplateId = input.TemplateID?.trim() || null;
        const template = requestedTemplateId
            ? await LoadReadableNotetakerTemplate(provider, requestedTemplateId, contextUser)
            : null;
        if (requestedTemplateId && !template) {
            throw new NotetakerPolicyError(
                'UNAUTHORIZED',
                'Specified notetaker template was not found or is not accessible to the caller.'
            );
        }

        const session = await provider.GetEntityObject<MJNotetakerSessionEntity>(NOTETAKER_SESSION_ENTITY, systemUser);
        if (input.SessionID) {
            const loaded = await session.Load(input.SessionID);
            if (!loaded) {
                throw new NotetakerPolicyError('INVALID_STATE', `NotetakerSession '${input.SessionID}' not found.`);
            }
            if (!UUIDsEqual(session.OwnerUserID, contextUser.ID) && !WellKnownUserSource.Instance.IsSystemUser(contextUser)) {
                throw new NotetakerPolicyError('UNAUTHORIZED', 'Only the session owner may start capture.');
            }
            if (session.Status !== 'Preparing') {
                throw new NotetakerPolicyError(
                    'INVALID_STATE',
                    `Cannot start session '${session.ID}' from status '${session.Status}'.`
                );
            }
            // F25: Re-verify caller Read access on any host record or calendar event link already on a Preparing session.
            await VerifyNotetakerCallerCanReadHostRecord(
                provider,
                session.HostEntityID ?? null,
                session.HostRecordID ?? null,
                contextUser
            );
            await VerifyNotetakerCallerCanReadCalendarEventLink(provider, session.CalendarEventLinkID, contextUser);
        } else {
            const hostEntityId = input.HostEntityID?.trim() || null;
            const hostRecordId = input.HostRecordID?.trim() || null;
            // F25: Verify caller Read permission on any host record or calendar event link before writing under System.
            await VerifyNotetakerCallerCanReadHostRecord(provider, hostEntityId, hostRecordId, contextUser);
            await VerifyNotetakerCallerCanReadCalendarEventLink(provider, input.CalendarEventLinkID, contextUser);

            session.OwnerUserID = contextUser.ID;
            session.NotetakerTypeID = notetakerType.ID;
            session.TemplateID = template?.ID ?? null;
            session.CaptureSurface = input.CaptureSurface ?? 'Desktop';
            session.HostEntityID = hostEntityId;
            session.HostRecordID = hostRecordId;
            session.CalendarEventLinkID = input.CalendarEventLinkID?.trim() || null;
            session.Title = (input.Title ?? '').trim() || 'Untitled Meeting Notes';
            session.VisibilityScope = input.VisibilityScope ?? 'Private';
            if (template?.ScratchpadPlaceholderMarkdown) {
                session.ScratchpadMarkdown = template.ScratchpadPlaceholderMarkdown;
            }
        }

        if (input.Participants && input.Participants.length > 0) {
            await ValidateInitialNotetakerParticipants(provider, input.Participants, contextUser);
        }

        session.DisclosureMethod = input.DisclosureMethod;
        session.DisclosureNoticeText = noticeText;
        session.DisclosurePostedAt = boundedDisclosurePostedAt;
        session.AudioRetentionPolicy = retentionPolicy;
        session.AudioDeleteAfterAt = audioDeleteAfterAt;
        session.Status = 'Recording';
        session.StartedAt = serverNow;

        if (!(await session.Save())) {
            throw new Error(`Failed to start NotetakerSession: ${session.LatestResult?.CompleteMessage || session.LatestResult?.Message || 'Save returned false'}`);
        }

        if (input.Participants && input.Participants.length > 0) {
            await PersistInitialNotetakerParticipants(provider, session.ID, input.Participants, contextUser, systemUser);
        }

        return session;
    }

    /**
     * Validates and stages one `MJOPUS1` recording shard (`Mic`, `System`, or `Mixed`) idempotently.
     */
    public async IngestShard(
        input: IngestNotetakerShardInput,
        contextUser: UserInfo
    ): Promise<IngestNotetakerShardResult> {
        const provider = this.provider;
        const systemUser = await this.resolveSystemUser(provider, contextUser);
        const session = await this.loadOwnedSession(provider, input.SessionID, contextUser, systemUser);

        if (session.Status !== 'Recording' && session.Status !== 'Paused') {
            throw new NotetakerPolicyError(
                'INVALID_STATE',
                `Session '${session.ID}' is not accepting shards in status '${session.Status}'.`
            );
        }
        if (!session.DisclosurePostedAt || !session.DisclosureMethod) {
            throw new NotetakerPolicyError(
                'DISCLOSURE_REQUIRED',
                'Cannot ingest recording shard without recorded disclosure.'
            );
        }
        if (!(input.RecordedAt instanceof Date) || Number.isNaN(input.RecordedAt.getTime())) {
            throw new NotetakerPolicyError(
                'DISCLOSURE_REQUIRED',
                'A valid UTC RecordedAt timestamp is required to ingest a recording shard.'
            );
        }
        const boundedRecordedAt = ValidateAndBoundNotetakerTimestamp(
            input.RecordedAt,
            this.now(),
            MAX_NOTETAKER_SHARD_PAST_AGE_MS,
            'RecordedAt'
        );
        if (boundedRecordedAt.getTime() < new Date(session.DisclosurePostedAt).getTime()) {
            throw new NotetakerPolicyError(
                'DISCLOSURE_REQUIRED',
                'Recording shard RecordedAt precedes session DisclosurePostedAt.'
            );
        }

        const parsed = ParseRecordingShard(input.ShardBytes);
        const sha256 = createHash('sha256').update(input.ShardBytes).digest('hex');

        // Idempotency check on (NotetakerSessionID, AudioChannel, ShardIndex)
        const rv = RunView.FromMetadataProvider(provider);
        const existingRes = await rv.RunView<Pick<MJNotetakerRecordingShardEntity, 'ID' | 'Sha256'>>(
            {
                EntityName: NOTETAKER_SHARD_ENTITY,
                ExtraFilter:
                    `NotetakerSessionID = '${EscapeSQLString(session.ID)}' ` +
                    `AND AudioChannel = '${EscapeSQLString(input.AudioChannel)}' ` +
                    `AND ShardIndex = ${parsed.ShardIndex}`,
                Fields: ['ID', 'Sha256'],
                MaxRows: 1,
                ResultType: 'simple',
            },
            systemUser
        );
        if (existingRes.Success && existingRes.Results.length > 0) {
            const existing = existingRes.Results[0];
            if (existing.Sha256.toLowerCase() === sha256) {
                return {
                    ShardID: existing.ID,
                    ShardIndex: parsed.ShardIndex,
                    Sha256: sha256,
                    Deduplicated: true,
                };
            }
            throw new NotetakerPolicyError(
                'SHARD_CONFLICT',
                `Conflicting bytes for shard index ${parsed.ShardIndex} on channel '${input.AudioChannel}'.`
            );
        }

        const shard = await provider.GetEntityObject<MJNotetakerRecordingShardEntity>(NOTETAKER_SHARD_ENTITY, systemUser);
        shard.NotetakerSessionID = session.ID;
        shard.AudioChannel = input.AudioChannel;
        shard.ShardIndex = parsed.ShardIndex;
        shard.StartSample = parsed.StartSample;
        shard.SampleCount = parsed.SampleCount;
        shard.Bytes = input.ShardBytes.byteLength;
        shard.Sha256 = sha256;
        shard.Data = BytesToBase64(input.ShardBytes);
        shard.RecordedAt = boundedRecordedAt;

        if (!(await shard.Save())) {
            throw new Error(`Failed to save NotetakerRecordingShard: ${shard.LatestResult?.CompleteMessage || shard.LatestResult?.Message || 'Save returned false'}`);
        }

        return {
            ShardID: shard.ID,
            ShardIndex: parsed.ShardIndex,
            Sha256: sha256,
            Deduplicated: false,
        };
    }

    /**
     * Appends a human-authored timestamped line to `ScratchpadMarkdown` and `ScratchpadAnchorsJSON`.
     * Human scratchpad content is strictly owned by the user and never altered by AI enhancement.
     */
    public async AppendScratchpadAnchor(
        input: AppendScratchpadAnchorInput,
        contextUser: UserInfo
    ): Promise<MJNotetakerSessionEntity_INotetakerScratchpadAnchor> {
        const provider = this.provider;
        const systemUser = await this.resolveSystemUser(provider, contextUser);
        const session = await this.loadOwnedSession(provider, input.SessionID, contextUser, systemUser);

        const existingMarkdown = session.ScratchpadMarkdown ?? '';
        const prefix = existingMarkdown.length > 0 && !existingMarkdown.endsWith('\n') ? '\n' : '';
        const charOffset = existingMarkdown.length + prefix.length;
        const line = input.NoteLine.trim();
        if (!line) {
            throw new Error('Scratchpad note line cannot be empty.');
        }

        if (typeof input.RecordingOffsetMs !== 'number' || !Number.isFinite(input.RecordingOffsetMs) || input.RecordingOffsetMs < 0) {
            throw new NotetakerPolicyError('INVALID_STATE', 'RecordingOffsetMs must be a finite non-negative number.');
        }

        const anchor: MJNotetakerSessionEntity_INotetakerScratchpadAnchor = {
            anchorId: randomUUID(),
            charOffset,
            timestampMs: Math.floor(input.RecordingOffsetMs),
        };

        const anchors: MJNotetakerSessionEntity_INotetakerScratchpadAnchor[] = [
            ...(Array.isArray(session.ScratchpadAnchorsJSONObject) ? session.ScratchpadAnchorsJSONObject : []),
            anchor,
        ];

        session.ScratchpadMarkdown = `${existingMarkdown}${prefix}${line}`;
        session.ScratchpadAnchorsJSON = JSON.stringify(anchors);
        if (!(await session.Save())) {
            throw new Error(`Failed to append scratchpad anchor: ${session.LatestResult?.CompleteMessage || session.LatestResult?.Message || 'Save returned false'}`);
        }
        return anchor;
    }

    /**
     * Assembles staged `MJOPUS1` shards by channel (`Mic`, `System`, `Mixed`), runs STT + diarization
     * (or uses validated pre-supplied live transcript segments for mic-only fast-path finalization),
     * writes normalized `Transcript` / `TranscriptionRun` / `TranscriptSegment` rows, and enforces
     * audio retention (`Delete After Transcription` purges shards immediately with zero permanent audio).
     */
    public async FinalizeAndTranscribe(
        sessionId: string,
        contextUser: UserInfo,
        options?: FinalizeNotetakerSessionOptions
    ): Promise<FinalizeNotetakerSessionResult> {
        const provider = this.provider;
        const systemUser = await this.resolveSystemUser(provider, contextUser);
        const session = await this.loadOwnedSession(provider, sessionId, contextUser, systemUser);

        const now = this.now();
        const observedStatus = session.Status;
        const baselineConfigJson = session.ConfigurationJSON ?? null;
        const existingLease = ReadNotetakerLease(baselineConfigJson);
        const isStaleTranscribing =
            observedStatus === 'Transcribing' &&
            IsNotetakerLeaseStale(existingLease, session.__mj_UpdatedAt, now, STALE_TRANSCRIBING_RECLAIM_MS);

        // ADV-5 & ADV-17: Strict lifecycle guard before mutating session or entering failure catch block
        if (observedStatus !== 'Recording' && observedStatus !== 'Paused' && observedStatus !== 'Failed' && !isStaleTranscribing) {
            throw new NotetakerPolicyError(
                'INVALID_STATE',
                `Cannot finalize NotetakerSession '${session.ID}' from status '${observedStatus}' (allowed: Recording, Paused, Failed, or stale Transcribing).`
            );
        }

        // ADV-16: Refuse to overwrite a Ready transcript when retrying from Failed with purged/incomplete shards
        if (observedStatus === 'Failed' && session.TranscriptID) {
            if (session.ShardsPurgedAt != null) {
                throw new NotetakerPolicyError(
                    'INVALID_STATE',
                    `NotetakerSession '${session.ID}' already has a transcript and its shards were purged; proceed to GenerateEnhancedNotes.`
                );
            }
            const existingTr = await provider.GetEntityObject<MJTranscriptEntity>(NOTETAKER_TRANSCRIPT_ENTITY, systemUser);
            if ((await existingTr.Load(session.TranscriptID)) && existingTr.Status === 'Ready') {
                throw new NotetakerPolicyError(
                    'INVALID_STATE',
                    `NotetakerSession '${session.ID}' already has a Ready transcript ('${existingTr.ID}'); proceed to GenerateEnhancedNotes.`
                );
            }
        }

        // ADV-5: Atomic compare-and-set claim with unique per-caller token in ConfigurationJSON._lease
        const lease = await ClaimNotetakerSessionLease({
            Session: session,
            ObservedStatus: observedStatus,
            TargetStatus: 'Transcribing',
            Now: now,
            SetEndedAt: true,
        });
        let currentClaimedConfigJson = lease.ClaimedConfigJson;

        let retainedAudioFileId: string | null = null;
        let audioStorageForCleanup: ReturnType<typeof CreateDefaultNotetakerAudioStorageAdapter> | null = null;
        let committedResult: {
            TranscriptID: string;
            TranscriptionRunID: string;
            SegmentCount: number;
            WordCount: number;
            DurationMs: number;
            DiarizationMethod: FinalizeNotetakerSessionResult['DiarizationMethod'];
            CompletedAt: Date;
        };

        try {
            const rv = RunView.FromMetadataProvider(provider);

            // ADV-1: Load shards per channel bounded by MAX_ASSEMBLY_SHARDS + 1 so dual-track meetings never silently truncate
            const byChannel = new Map<MJNotetakerRecordingShardEntity['AudioChannel'], MJNotetakerRecordingShardEntity[]>();
            let totalLoadedShards = 0;
            for (const channel of NOTETAKER_AUDIO_CHANNELS) {
                const channelRes = await rv.RunView<MJNotetakerRecordingShardEntity>(
                    {
                        EntityName: NOTETAKER_SHARD_ENTITY,
                        ExtraFilter:
                            `NotetakerSessionID = '${EscapeSQLString(session.ID)}' ` +
                            `AND AudioChannel = '${EscapeSQLString(channel)}'`,
                        OrderBy: 'ShardIndex ASC',
                        MaxRows: MAX_ASSEMBLY_SHARDS + 1,
                        IncludeBinaryFields: true,
                        ResultType: 'entity_object',
                    },
                    systemUser
                );
                if (!channelRes.Success) {
                    throw new Error(`Failed to load '${channel}' recording shards: ${channelRes.ErrorMessage}`);
                }
                const rows = channelRes.Results ?? [];
                if (rows.length > MAX_ASSEMBLY_SHARDS) {
                    throw new Error(
                        `Recording channel '${channel}' on session '${session.ID}' exceeds MAX_ASSEMBLY_SHARDS (${MAX_ASSEMBLY_SHARDS}); refusing partial transcription and keeping shards intact.`
                    );
                }
                if (rows.length > 0) {
                    byChannel.set(channel, rows);
                    totalLoadedShards += rows.length;
                }
            }

            const validPreSupplied = NormalizePreSuppliedNotetakerSegments(options?.PreSuppliedSegments);
            if (totalLoadedShards === 0 && validPreSupplied.length === 0) {
                throw new Error(`No recording shards found for NotetakerSession '${session.ID}'.`);
            }

            const participantsRes = await rv.RunView<MJNotetakerSessionParticipantEntity>(
                {
                    EntityName: NOTETAKER_PARTICIPANT_ENTITY,
                    ExtraFilter: `NotetakerSessionID = '${EscapeSQLString(session.ID)}'`,
                    MaxRows: 200,
                    ResultType: 'entity_object',
                },
                systemUser
            );
            const participants = participantsRes.Success ? (participantsRes.Results ?? []) : [];
            const participantBySpeakerKey = new Map<string, MJNotetakerSessionParticipantEntity>();
            for (const p of participants) {
                if (p.MappedSpeakerKey) {
                    participantBySpeakerKey.set(p.MappedSpeakerKey.toLowerCase(), p);
                }
            }

            const sttAdapter = this.deps.SpeechToText ?? CreateDefaultNotetakerSttAdapter();
            const assembledSegments: AssembledNotetakerSegment[] = [];

            let maxDurationMs = 0;
            const channelWavsForRetention: Buffer[] = [];
            let lastProviderName = 'MemberJunction STT';
            let lastExecutionLocation: MJTranscriptionRunEntity['ExecutionLocation'] = 'Cloud';
            let lastAiPromptRunId: string | null = null;
            let lastAiModelId: string | null = null;
            let observedDiarization: MJTranscriptionRunEntity['DiarizationMethod'] = 'None';

            const hasMic = (byChannel.get('Mic')?.length ?? 0) > 0;
            const hasSystem = (byChannel.get('System')?.length ?? 0) > 0;
            const useLiveTranscriptFastPath =
                validPreSupplied.length > 0 && !hasSystem && (byChannel.size === 0 || (hasMic && byChannel.size === 1));

            if (useLiveTranscriptFastPath) {
                const fastPath = await AssembleLiveTranscriptFastPath({
                    ChannelShards: byChannel.values(), DecodeChannelShards: (s) => this.decodeChannelShards(s),
                    PreSupplied: validPreSupplied, OwnerUserID: session.OwnerUserID,
                    OwnerDisplayName: contextUser.Name || 'Owner', ParticipantBySpeakerKey: participantBySpeakerKey,
                });
                maxDurationMs = Math.max(maxDurationMs, fastPath.DurationMs);
                channelWavsForRetention.push(...fastPath.Wavs);
                lastProviderName = 'Live Call Agent Transcript';
                observedDiarization = 'SingleSpeaker';
                assembledSegments.push(...fastPath.Segments);
            } else {
                for (const [channel, channelShards] of byChannel.entries()) {
                    const assembled = await this.decodeChannelShards(channelShards);
                    maxDurationMs = Math.max(maxDurationMs, assembled.DurationMs);
                    channelWavsForRetention.push(assembled.Wav);
                    if (IsSilentPcm16Wav(assembled.Wav)) continue;

                    const isMicTrack = channel === 'Mic';
                    const sttResult = await sttAdapter.TranscribeAudio({
                        AudioData: assembled.Wav,
                        FileName: `notetaker-${session.ID}-${channel.toLowerCase()}.wav`,
                        Diarize: !isMicTrack,
                        SpeakerCountHint: !isMicTrack ? Math.max(1, participants.length) : 1,
                        ContextUser: contextUser,
                    });

                    if (!sttResult.Success) {
                        throw new Error(`STT failed for channel '${channel}': ${sttResult.ErrorMessage ?? 'Unknown error'}`);
                    }

                    lastProviderName = sttResult.ProviderName ?? lastProviderName;
                    lastExecutionLocation = sttResult.ExecutionLocation ?? lastExecutionLocation;
                    lastAiPromptRunId = sttResult.AIPromptRunID ?? lastAiPromptRunId;
                    lastAiModelId = sttResult.AIModelID ?? lastAiModelId;
                    if (sttResult.DiarizationMethod && sttResult.DiarizationMethod !== 'None') {
                        observedDiarization = sttResult.DiarizationMethod;
                    }

                    const rawSegments: SpeechTranscriptSegment[] =
                        sttResult.Segments && sttResult.Segments.length > 0
                            ? sttResult.Segments
                            : sttResult.Transcript.trim()
                              ? [
                                    {
                                        StartMs: 0,
                                        EndMs: Math.max(0, assembled.DurationMs),
                                        Text: sttResult.Transcript.trim(),
                                        IsFinal: true,
                                    },
                                ]
                              : [];

                    assembledSegments.push(
                        ...MapSttSegmentsForChannel({
                            Channel: channel,
                            RawSegments: rawSegments,
                            OwnerUserID: session.OwnerUserID,
                            OwnerDisplayName: contextUser.Name || 'Owner',
                            ParticipantBySpeakerKey: participantBySpeakerKey,
                        })
                    );

                    // ADV-23: Renew lease heartbeat after each channel completes so long dual-track runs never look stale
                    if (byChannel.size > 1) {
                        currentClaimedConfigJson = await RenewNotetakerSessionLease({
                            Session: session,
                            Phase: 'Transcribing',
                            ClaimToken: lease.ClaimToken,
                            ClaimedAtIso: lease.ClaimedAtIso,
                            CurrentClaimedConfigJson: currentClaimedConfigJson,
                            Now: this.now(),
                        });
                    }
                }
            }

            assembledSegments.sort((a, b) => a.StartMs - b.StartMs || a.EndMs - b.EndMs);

            const diarizationMethod: MJTranscriptionRunEntity['DiarizationMethod'] =
                hasMic && hasSystem
                    ? 'DualTrack'
                    : hasMic && !hasSystem && byChannel.size === 1
                      ? 'SingleSpeaker'
                      : observedDiarization;

            const completedAt = this.now();
            const persisted = await PersistAssembledNotetakerTranscript({
                Provider: provider,
                Session: session,
                SystemUser: systemUser,
                ContextUser: contextUser,
                Segments: assembledSegments,
                DurationMs: maxDurationMs,
                ExecutionLocation: lastExecutionLocation,
                ProviderName: lastProviderName,
                AIModelID: lastAiModelId,
                AIPromptRunID: lastAiPromptRunId,
                DiarizationMethod: diarizationMethod,
                StartedAt: now,
                CompletedAt: completedAt,
            });
            const savedSegmentMeta = persisted.SavedSegments;
            const wordCount = persisted.WordCount;

            // Enrich ScratchpadAnchorsJSON with resolved nearest transcriptSegmentId (never mutating ScratchpadMarkdown!)
            if (Array.isArray(session.ScratchpadAnchorsJSONObject) && savedSegmentMeta.length > 0) {
                const enriched = session.ScratchpadAnchorsJSONObject.map((anchor) => {
                    const match = FindNearestNotetakerSegment(savedSegmentMeta, anchor.timestampMs);
                    return match ? { ...anchor, transcriptSegmentId: match.ID } : anchor;
                });
                session.ScratchpadAnchorsJSON = JSON.stringify(enriched);
            }

            // Retain mixed dual-track audio ONLY when policy explicitly opts in; default 'Delete After Transcription' stores NO file
            if (session.AudioRetentionPolicy !== 'Delete After Transcription' && channelWavsForRetention.length > 0) {
                const audioStorage = this.deps.AudioStorage ?? CreateDefaultNotetakerAudioStorageAdapter(provider);
                audioStorageForCleanup = audioStorage;
                const mixedWav = MixPcm16Wavs(channelWavsForRetention);
                const stored = await audioStorage.StoreRetainedAudio({
                    SessionID: session.ID,
                    OwnerUserID: session.OwnerUserID,
                    FileName: `notetaker-${session.ID}.wav`,
                    WavBytes: mixedWav,
                    ContextUser: systemUser,
                });
                retainedAudioFileId = stored.FileID;
            }

            const commitOpts = BuildLeaseReleaseSaveOptions('Transcribing', currentClaimedConfigJson);
            session.TranscriptID = persisted.TranscriptID;
            session.DurationMs = maxDurationMs;
            session.AudioFileID = retainedAudioFileId;
            session.ErrorMessage = null;
            session.FailedShardRetentionUntil = null;
            session.ConfigurationJSON = ClearNotetakerLease(currentClaimedConfigJson);
            session.Status = 'Enhancing';
            if (!(await session.Save(commitOpts))) {
                throw new Error(
                    `Failed to transition NotetakerSession '${session.ID}' to Enhancing: ${
                        session.LatestResult?.CompleteMessage || session.LatestResult?.Message || 'Save returned false'
                    }`
                );
            }
            retainedAudioFileId = null; // Commit point reached — never roll session back to Failed past here (ADV-16)
            committedResult = {
                TranscriptID: persisted.TranscriptID,
                TranscriptionRunID: persisted.TranscriptionRunID,
                SegmentCount: assembledSegments.length,
                WordCount: wordCount,
                DurationMs: maxDurationMs,
                DiarizationMethod: diarizationMethod,
                CompletedAt: completedAt,
            };
        } catch (error) {
            if (retainedAudioFileId && audioStorageForCleanup?.DeleteRetainedAudio) {
                await audioStorageForCleanup.DeleteRetainedAudio(retainedAudioFileId, systemUser).catch(() => {});
            }
            const msg = error instanceof Error ? error.message : String(error);
            // ADV-5: Conditional failure save on our own claim token so a displaced worker never overwrites a committed Enhancing session
            const failOpts = BuildLeaseReleaseSaveOptions('Transcribing', currentClaimedConfigJson);
            session.Status = 'Failed';
            session.ErrorMessage = msg;
            session.ConfigurationJSON = ClearNotetakerLease(currentClaimedConfigJson);
            session.FailedShardRetentionUntil = ComputeNotetakerFailedShardRetentionUntil(this.now());
            await session.Save(failOpts).catch((saveErr) => LogError(`BaseNotetaker failure-state save error: ${saveErr}`));
            throw error;
        }

        // ADV-16: Post-commit shard purge & subclass hook NEVER flip a committed 'Enhancing' session back to 'Failed'.
        let shardsPurgedCount = 0;
        try {
            const purgeRes = await PurgeSessionRecordingShards(provider, session, systemUser, committedResult.CompletedAt);
            shardsPurgedCount = purgeRes.PurgedShardCount;
        } catch (purgeErr) {
            LogError(`BaseNotetaker post-commit shard purge deferred to janitor for session '${session.ID}': ${purgeErr}`);
        }

        try {
            await this.afterSessionTranscribed(session, committedResult.TranscriptID, contextUser);
        } catch (hookErr) {
            LogError(`BaseNotetaker afterSessionTranscribed hook error for session '${session.ID}': ${hookErr}`);
        }

        return {
            SessionID: session.ID,
            TranscriptID: committedResult.TranscriptID,
            TranscriptionRunID: committedResult.TranscriptionRunID,
            SegmentCount: committedResult.SegmentCount,
            WordCount: committedResult.WordCount,
            DurationMs: committedResult.DurationMs,
            DiarizationMethod: committedResult.DiarizationMethod,
            ShardsPurgedCount: shardsPurgedCount,
            AudioFileID: session.AudioFileID,
        };
    }

    /**
     * Produces structured AI-enhanced notes anchored to the user's immutable `ScratchpadMarkdown`,
     * with single-pass email redaction/restoration, bounded chunking, and segment-range citations.
     */
    public async GenerateEnhancedNotes(
        input: GenerateNotetakerNotesInput,
        contextUser: UserInfo
    ): Promise<GenerateNotetakerNotesResult> {
        const provider = this.provider;
        const systemUser = await this.resolveSystemUser(provider, contextUser);
        const session = await this.loadOwnedSession(provider, input.SessionID, contextUser, systemUser);
        // ADV-5 & ADV-22: Allow Enhancing, Completed, or Failed-with-Ready-transcript; acquire unique per-caller DB lease
        const observedStatus = session.Status;
        if (observedStatus !== 'Enhancing' && observedStatus !== 'Completed' && observedStatus !== 'Failed') {
            throw new NotetakerPolicyError(
                'INVALID_STATE',
                `Cannot enhance notes for NotetakerSession '${session.ID}' in status '${observedStatus}' (allowed: Enhancing, Completed, or Failed with Ready transcript).`
            );
        }
        if (!session.TranscriptID) {
            throw new NotetakerPolicyError('INVALID_STATE', `Session '${session.ID}' has no finalized transcript yet.`);
        }
        if (observedStatus === 'Failed') {
            const trCheck = await provider.GetEntityObject<MJTranscriptEntity>(NOTETAKER_TRANSCRIPT_ENTITY, systemUser);
            if (!(await trCheck.Load(session.TranscriptID)) || trCheck.Status !== 'Ready') {
                throw new NotetakerPolicyError(
                    'INVALID_STATE',
                    `Cannot enhance Failed NotetakerSession '${session.ID}' without a Ready transcript.`
                );
            }
        }
        const now = this.now();
        const baselineConfigJson = session.ConfigurationJSON ?? null;
        const existingLease = ReadNotetakerLease(baselineConfigJson);
        if (
            existingLease?.phase === 'Enhancing' &&
            !IsNotetakerLeaseStale(existingLease, session.__mj_UpdatedAt, now, STALE_ENHANCING_RECLAIM_MS)
        ) {
            throw new NotetakerPolicyError('INVALID_STATE', `NotetakerSession '${session.ID}' is already being enhanced.`);
        }
        const enhanceLease = await ClaimNotetakerSessionLease({
            Session: session,
            ObservedStatus: observedStatus,
            TargetStatus: 'Enhancing',
            Now: now,
        });
        try {
            return await this.runGenerateEnhancedNotes(provider, session, input, contextUser, systemUser, enhanceLease.ClaimedConfigJson);
        } catch (err) {
            const restoreOpts = BuildLeaseReleaseSaveOptions('Enhancing', enhanceLease.ClaimedConfigJson);
            session.Status = observedStatus === 'Completed' ? 'Completed' : 'Enhancing';
            session.ConfigurationJSON = ClearNotetakerLease(enhanceLease.ClaimedConfigJson);
            await session.Save(restoreOpts).catch((restoreErr) => LogError(`BaseNotetaker enhance lease release error: ${restoreErr}`));
            throw err;
        }
    }

    private async runGenerateEnhancedNotes(
        provider: IMetadataProvider,
        session: MJNotetakerSessionEntity,
        input: GenerateNotetakerNotesInput,
        contextUser: UserInfo,
        systemUser: UserInfo,
        claimedConfigJson: string
    ): Promise<GenerateNotetakerNotesResult> {

        const originalScratchpad = session.ScratchpadMarkdown ?? '';
        const rv = RunView.FromMetadataProvider(provider);

        const transcript = await provider.GetEntityObject<MJTranscriptEntity>(NOTETAKER_TRANSCRIPT_ENTITY, systemUser);
        if (!(await transcript.Load(session.TranscriptID)) || !transcript.ActiveTranscriptionRunID) {
            throw new NotetakerPolicyError('INVALID_STATE', `Transcript '${session.TranscriptID}' has no active run.`);
        }

        const segRes = await rv.RunView<NotetakerLoadedSegment>(
            {
                EntityName: NOTETAKER_TRANSCRIPT_SEGMENT_ENTITY,
                ExtraFilter: `TranscriptionRunID = '${EscapeSQLString(transcript.ActiveTranscriptionRunID)}'`,
                Fields: ['ID', 'Sequence', 'StartMs', 'EndMs', 'AudioChannel', 'SpeakerKey', 'SpeakerLabel', 'SpeakerUserID', 'Text'],
                OrderBy: 'Sequence ASC',
                MaxRows: MAX_SEGMENT_QUERY_ROWS,
                ResultType: 'simple',
            },
            systemUser
        );
        if (!segRes.Success) {
            throw new Error(`Failed to load transcript segments: ${segRes.ErrorMessage}`);
        }
        const segments = segRes.Results ?? [];

        const participantsRes = await rv.RunView<Pick<MJNotetakerSessionParticipantEntity, 'DisplayName' | 'Email' | 'Role'>>(
            {
                EntityName: NOTETAKER_PARTICIPANT_ENTITY,
                ExtraFilter: `NotetakerSessionID = '${EscapeSQLString(session.ID)}'`,
                Fields: ['DisplayName', 'Email', 'Role'],
                MaxRows: 200,
                ResultType: 'simple',
            },
            systemUser
        );
        const participants = participantsRes.Success ? (participantsRes.Results ?? []) : [];

        const explicitTemplateId = input.TemplateID?.trim() || null;
        const templateId = explicitTemplateId ?? session.TemplateID;
        const template = templateId ? await LoadReadableNotetakerTemplate(provider, templateId, contextUser) : null;
        if (explicitTemplateId && !template) {
            throw new NotetakerPolicyError('UNAUTHORIZED', 'Specified notetaker template was not found or is not accessible to the caller.');
        }
        const notetakerType = await LoadNotetakerTypeRecord(provider, session.NotetakerTypeID, undefined, systemUser);
        const rawDomainContext = await this.resolveDomainContext(session, contextUser);
        const cardEnhancement = await ResolveNotetakerCardEnhancementContext(
            session,
            input.LiveAgentSessionID,
            rawDomainContext,
            contextUser,
            provider,
        );
        const domainContext = cardEnhancement.DomainContext;

        // Global email redaction across transcript + scratchpad prior to LLM prompt
        const participantEmails = participants.map((p) => p.Email);
        const rawTranscriptLines = segments.map(
            (s, idx) => `[seg:${idx} ${FormatNotetakerMs(s.StartMs)}] ${s.SpeakerLabel || s.SpeakerKey || 'Speaker'}: ${s.Text}`
        );
        const combinedForRedaction = `${originalScratchpad}\n---TRANSCRIPT---\n${rawTranscriptLines.join('\n')}`;
        const { Redacted, TokenToEmail } = RedactNotetakerEmails(combinedForRedaction, participantEmails);
        const splitIdx = Redacted.indexOf('\n---TRANSCRIPT---\n');
        const redactedScratchpad = splitIdx >= 0 ? Redacted.slice(0, splitIdx) : Redacted;
        const redactedTranscriptText = splitIdx >= 0 ? Redacted.slice(splitIdx + '\n---TRANSCRIPT---\n'.length) : '';

        const chunked = ChunkNotetakerTranscriptBounded(
            redactedTranscriptText,
            DEFAULT_MAX_TRANSCRIPT_CHUNK_CHARS,
            DEFAULT_MAX_TRANSCRIPT_CHUNKS
        );

        const sectionsMarkdown = FormatNotetakerTemplateSections(template);
        const enhancer = this.deps.Enhancer ?? CreateDefaultNotetakerEnhancementAdapter(provider);
        const enhanced = await enhancer.EnhanceNotes({
            SessionTitle: session.Title ?? 'Meeting Notes',
            TemplateName: template?.Name ?? null,
            TemplateSectionsMarkdown: sectionsMarkdown,
            TemplatePromptInstructions: template?.PromptInstructions ?? null,
            ScratchpadMarkdown: redactedScratchpad,
            ScratchpadAnchors: Array.isArray(session.ScratchpadAnchorsJSONObject) ? session.ScratchpadAnchorsJSONObject : [],
            TranscriptChunks: chunked.Chunks,
            DomainContext: domainContext,
            LiveCallCardContext: cardEnhancement.LiveCallCardContext,
            EnhancementPromptID: notetakerType.EnhancementPromptID ?? null,
            ContextUser: contextUser,
        });

        if (!enhanced.Success) {
            throw new Error(`Note enhancement failed: ${enhanced.ErrorMessage ?? 'Unknown error'}`);
        }

        let restoredMarkdown = RestoreNotetakerEmails(enhanced.MarkdownBody, TokenToEmail);
        if (restoredMarkdown.length > DEFAULT_MAX_NOTE_BODY_CHARS) {
            restoredMarkdown = restoredMarkdown.slice(0, DEFAULT_MAX_NOTE_BODY_CHARS);
        }

        const citations = BuildDefaultNotetakerCitations(
            segments,
            transcript.ActiveTranscriptionRunID,
            chunked.IncludedLineCount
        );
        const noteKind = input.Kind ?? 'Enhanced';

        const { Note: note, VersionNumber: nextVersion } = await PersistVersionedNotetakerNote({
            Provider: provider,
            SystemUser: systemUser,
            Session: session,
            TemplateID: template?.ID ?? null,
            NoteKind: noteKind,
            Title: input.Title ?? session.Title ?? 'Enhanced Meeting Notes',
            MarkdownBody: restoredMarkdown,
            Citations: citations,
            AIPromptRunID: enhanced.AIPromptRunID ?? null,
        });

        // Complete session with enforced concurrency check while preserving original ScratchpadMarkdown
        const completeOpts = BuildLeaseReleaseSaveOptions('Enhancing', claimedConfigJson);
        session.Status = 'Completed';
        session.ErrorMessage = null;
        session.ConfigurationJSON = ClearNotetakerLease(claimedConfigJson);
        if (!(await session.Save(completeOpts))) {
            throw new Error(
                `Failed to transition NotetakerSession '${session.ID}' to Completed: ${
                    session.LatestResult?.CompleteMessage || session.LatestResult?.Message || 'Save returned false'
                }`
            );
        }

        await this.afterNotesGenerated(session, note, contextUser);
        await this.afterSessionCompleted(session, note, contextUser);

        return {
            NoteID: note.ID,
            VersionNumber: nextVersion,
            MarkdownBody: restoredMarkdown,
            Citations: citations,
            ...(cardEnhancement.CardCitations !== undefined ? { CardCitations: cardEnhancement.CardCitations } : {}),
            AIPromptRunID: enhanced.AIPromptRunID ?? null,
            ScratchpadPreserved: (session.ScratchpadMarkdown ?? '') === originalScratchpad,
            TranscriptTruncated: chunked.Truncated,
        };
    }

    /** Attaches an owned Live Call Agent session onto a Recording/Paused Notetaker session. */
    public async AttachLiveAgentSession(
        input: AttachNotetakerLiveAgentSessionInput,
        contextUser: UserInfo,
    ): Promise<AttachNotetakerLiveAgentSessionResult> {
        const provider = this.provider;
        const systemUser = await this.resolveSystemUser(provider, contextUser);
        return AttachNotetakerLiveAgentSession(input, contextUser, provider, systemUser);
    }

    /**
     * Publishes a `NotetakerNote` as an MJ Doc (`MJ: Artifacts`) delegated to `MJ: Notetaker Sessions`
     * so `NotetakerArtifactPermissionDelegate` enforces owner/participant/shared visibility.
     */
    public async PublishNoteToArtifact(
        noteId: string,
        contextUser: UserInfo
    ): Promise<PublishNotetakerNoteResult> {
        if (!IsValidUUID(noteId)) {
            throw new NotetakerPolicyError('INVALID_STATE', `Invalid NotetakerNote ID '${noteId}'.`);
        }
        const provider = this.provider;
        const systemUser = await this.resolveSystemUser(provider, contextUser);

        const note = await provider.GetEntityObject<MJNotetakerNoteEntity>(NOTETAKER_NOTE_ENTITY, systemUser);
        if (!(await note.Load(noteId))) {
            throw new NotetakerPolicyError('INVALID_STATE', `NotetakerNote '${noteId}' not found.`);
        }

        const session = await this.loadOwnedSession(provider, note.NotetakerSessionID, contextUser, systemUser);
        return PublishNotetakerNoteToArtifactRecord({
            Provider: provider,
            SystemUser: systemUser,
            Note: note,
            Session: session,
        });
    }

    // ── Narrow virtual domain hooks for subclasses ────────────────────────────────────────────
    protected async resolveDomainContext(_session: MJNotetakerSessionEntity, _contextUser: UserInfo): Promise<NotetakerDomainContext> { return {}; }
    protected async afterSessionTranscribed(_session: MJNotetakerSessionEntity, _transcriptId: string, _contextUser: UserInfo): Promise<void> {}
    protected async afterNotesGenerated(_session: MJNotetakerSessionEntity, _note: MJNotetakerNoteEntity, _contextUser: UserInfo): Promise<void> {}
    protected async afterSessionCompleted(_session: MJNotetakerSessionEntity, _note: MJNotetakerNoteEntity, _contextUser: UserInfo): Promise<void> {}

    // ── Internal helpers ──────────────────────────────────────────────────────────────────────
    protected get provider(): IMetadataProvider { return this.deps.Provider ?? Metadata.Provider; }
    protected now(): Date { return this.deps.Now ? this.deps.Now() : new Date(); }
    protected async resolveSystemUser(provider: IMetadataProvider, fallback: UserInfo): Promise<UserInfo> {
        return (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? fallback;
    }
    protected loadOwnedSession(provider: IMetadataProvider, sessionId: string, contextUser: UserInfo, systemUser: UserInfo): Promise<MJNotetakerSessionEntity> {
        return LoadOwnedNotetakerSession(provider, sessionId, contextUser, systemUser);
    }
    private async decodeChannelShards(shards: ReadonlyArray<MJNotetakerRecordingShardEntity>): Promise<{ Wav: Buffer; DurationMs: number }> {
        if (this.deps.DecodeChannelShards) return this.deps.DecodeChannelShards(shards);
        const parsedShards = shards.map((s) => {
            if (typeof s.Data !== 'string' || s.Data.length === 0) {
                throw new Error(`Recording shard ${s.ShardIndex} on channel '${s.AudioChannel}' is missing binary Data payload.`);
            }
            return ParseRecordingShard(Base64ToBytes(s.Data));
        });
        const assembled = AssembleOpusRecordingPcm(parsedShards, null, null, CreateLibopusDecoder());
        return { Wav: assembled.Wav, DurationMs: Math.round((assembled.Pcm.length / RECORDING_SAMPLE_RATE) * 1000) };
    }
}
