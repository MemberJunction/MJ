import {
    BaseRemotableOperation,
    type IMetadataProvider,
    LogError,
    RemoteOperationError,
    type RemoteOpServerContext,
    type UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import type {
    MJNotetakerNoteEntity,
    MJNotetakerNoteEntity_INotetakerNoteCitation,
    MJNotetakerRecordingShardEntity,
    MJNotetakerSessionEntity,
    MJNotetakerSessionEntity_INotetakerScratchpadAnchor,
} from '@memberjunction/core-entities';
import { Base64ToBytes, IsValidUUID, RegisterClass } from '@memberjunction/global';
import { BaseNotetaker } from './BaseNotetaker';
import { LoadNotetakerTypeRecord } from './notetaker-helpers';
import { AssertNotetakerEnabledByOrg, AssertNotetakerLiveCallAgentEnabledByOrg } from './notetaker-org-governance';
import type {
    AttachNotetakerLiveAgentSessionInput,
    AttachNotetakerLiveAgentSessionResult,
    NotetakerCardCitation,
} from './notetaker-live-agent-cards';
import {
    NOTETAKER_NOTE_ENTITY,
    NOTETAKER_PARTICIPANT_ENTITY,
    NOTETAKER_SESSION_ENTITY,
    NOTETAKER_SHARD_ENTITY,
    NOTETAKER_TRANSCRIPTION_RUN_ENTITY,
    NOTETAKER_TRANSCRIPT_ENTITY,
    NOTETAKER_TRANSCRIPT_SEGMENT_ENTITY,
    NotetakerPolicyError,
    type FinalizeNotetakerSessionResult,
    type IngestNotetakerShardResult,
    type NotetakerInitialParticipant,
    type NotetakerPreSuppliedTranscriptSegment,
    type PublishNotetakerNoteResult,
} from './notetaker-types';

/** Stable Remote Operation keys for the Notetaker server capture & lifecycle surface (F23). */
export const NOTETAKER_REMOTE_OPERATION_KEYS = Object.freeze({
    START_SESSION: 'Notetaker.StartSession',
    INGEST_SHARD: 'Notetaker.IngestShard',
    APPEND_SCRATCHPAD_ANCHOR: 'Notetaker.AppendScratchpadAnchor',
    ATTACH_LIVE_AGENT_SESSION: 'Notetaker.AttachLiveAgentSession',
    FINALIZE_AND_TRANSCRIBE: 'Notetaker.FinalizeAndTranscribe',
    GENERATE_ENHANCED_NOTES: 'Notetaker.GenerateEnhancedNotes',
    PUBLISH_NOTE_TO_ARTIFACT: 'Notetaker.PublishNoteToArtifact',
} as const);

/** JSON-serializable wire input for `Notetaker.StartSession` Remote Operation. */
export interface NotetakerStartSessionOpInput {
    SessionID?: string;
    Title?: string | null;
    NotetakerTypeID?: string;
    NotetakerTypeCode?: string;
    TemplateID?: string | null;
    CaptureSurface?: MJNotetakerSessionEntity['CaptureSurface'];
    HostEntityID?: string | null;
    HostRecordID?: string | null;
    CalendarEventLinkID?: string | null;
    DisclosureMethod: MJNotetakerSessionEntity['DisclosureMethod'];
    DisclosureNoticeText: string;
    /** ISO-8601 UTC timestamp when mandatory disclosure was posted or confirmed. */
    DisclosurePostedAt: string;
    AudioRetentionPolicy?: MJNotetakerSessionEntity['AudioRetentionPolicy'];
    AudioDeleteAfterAt?: string | null;
    VisibilityScope?: MJNotetakerSessionEntity['VisibilityScope'];
    Participants?: ReadonlyArray<NotetakerInitialParticipant>;
    BotJoin?: boolean;
}

/** JSON-serializable wire output for `Notetaker.StartSession` Remote Operation. */
export interface NotetakerStartSessionOpOutput {
    SessionID: string;
    OwnerUserID: string;
    Status: MJNotetakerSessionEntity['Status'];
    DisclosureMethod: MJNotetakerSessionEntity['DisclosureMethod'];
    DisclosurePostedAt: string;
    StartedAt: string;
    AudioRetentionPolicy: MJNotetakerSessionEntity['AudioRetentionPolicy'];
    VisibilityScope: MJNotetakerSessionEntity['VisibilityScope'];
}

/** JSON-serializable wire input for `Notetaker.IngestShard` Remote Operation. */
export interface NotetakerIngestShardOpInput {
    SessionID: string;
    AudioChannel: MJNotetakerRecordingShardEntity['AudioChannel'];
    /** Base64-encoded `MJOPUS1` wire-format recording shard bytes. */
    ShardDataBase64: string;
    /** ISO-8601 UTC timestamp when the recording shard was captured. */
    RecordedAt: string;
}

/** JSON-serializable wire output for `Notetaker.IngestShard` Remote Operation. */
export type NotetakerIngestShardOpOutput = IngestNotetakerShardResult;

/** JSON-serializable wire input for `Notetaker.AppendScratchpadAnchor` Remote Operation. */
export interface NotetakerAppendScratchpadAnchorOpInput {
    SessionID: string;
    NoteLine: string;
    RecordingOffsetMs: number;
}

/** JSON-serializable wire output for `Notetaker.AppendScratchpadAnchor` Remote Operation. */
export type NotetakerAppendScratchpadAnchorOpOutput = MJNotetakerSessionEntity_INotetakerScratchpadAnchor;

/** JSON-serializable wire input for `Notetaker.FinalizeAndTranscribe` Remote Operation. */
export interface NotetakerFinalizeAndTranscribeOpInput {
    SessionID: string;
    /** Optional pre-captured user live transcript segments for mic-only fast-path finalization. */
    PreSuppliedSegments?: ReadonlyArray<NotetakerPreSuppliedTranscriptSegment>;
}

/** JSON-serializable wire output for `Notetaker.FinalizeAndTranscribe` Remote Operation. */
export type NotetakerFinalizeAndTranscribeOpOutput = FinalizeNotetakerSessionResult;

/** JSON-serializable wire input for `Notetaker.AttachLiveAgentSession` Remote Operation. */
export type NotetakerAttachLiveAgentSessionOpInput = AttachNotetakerLiveAgentSessionInput;

/** JSON-serializable wire output for `Notetaker.AttachLiveAgentSession` Remote Operation. */
export type NotetakerAttachLiveAgentSessionOpOutput = AttachNotetakerLiveAgentSessionResult;

/** JSON-serializable wire input for `Notetaker.GenerateEnhancedNotes` Remote Operation. */
export interface NotetakerGenerateEnhancedNotesOpInput {
    SessionID: string;
    TemplateID?: string | null;
    Kind?: MJNotetakerNoteEntity['Kind'];
    Title?: string | null;
    LiveAgentSessionID?: string | null;
}

/** JSON-serializable wire output for `Notetaker.GenerateEnhancedNotes` Remote Operation. */
export interface NotetakerGenerateEnhancedNotesOpOutput {
    NoteID: string;
    VersionNumber: number;
    MarkdownBody: string;
    Citations: MJNotetakerNoteEntity_INotetakerNoteCitation[];
    CardCitations?: NotetakerCardCitation[];
    AIPromptRunID: string | null;
    ScratchpadPreserved: boolean;
    TranscriptTruncated: boolean;
}

/** JSON-serializable wire input for `Notetaker.PublishNoteToArtifact` Remote Operation. */
export interface NotetakerPublishNoteToArtifactOpInput {
    NoteID: string;
}

/** JSON-serializable wire output for `Notetaker.PublishNoteToArtifact` Remote Operation. */
export type NotetakerPublishNoteToArtifactOpOutput = PublishNotetakerNoteResult;

/** API key scope required for all mutating Notetaker Remote Operations (F23). */
const NOTETAKER_OPERATION_REQUIRED_SCOPE = 'entity:update';

/**
 * Maximum Base64 character length corresponding to the 2 MiB recording shard ceiling
 * (`ceil(2_097_152 / 3) * 4 = 2_796_204`) checked BEFORE decoding to bound per-request allocation.
 */
const MAX_SHARD_BASE64_CHARS = 2_796_204;

/** Valid audio channel values matching `MJNotetakerRecordingShardEntity['AudioChannel']`. */
const VALID_AUDIO_CHANNELS: ReadonlySet<string> = new Set(['Mic', 'System', 'Mixed']);

/** Strict Base64 syntax check (standard alphabet with optional padding, no whitespace/control chars). */
const STRICT_BASE64_REGEX = /^[A-Za-z0-9+/]*={0,2}$/;

function isAuthenticatedActiveUser(user: UserInfo | null | undefined): boolean {
    return Boolean(user && user.ID?.trim() && user.IsActive !== false);
}

function assertRequiredUuid(raw: unknown, fieldName: string): string {
    if (typeof raw !== 'string' || !IsValidUUID(raw.trim())) {
        throw new RemoteOperationError('INVALID_INPUT', `${fieldName} must be a valid UUID string.`);
    }
    return raw.trim();
}

function assertOptionalUuid(raw: unknown, fieldName: string): string | undefined {
    if (raw == null || raw === '') {
        return undefined;
    }
    return assertRequiredUuid(raw, fieldName);
}

function assertRequiredString(raw: unknown, fieldName: string): string {
    if (typeof raw !== 'string' || !raw.trim()) {
        throw new RemoteOperationError('INVALID_INPUT', `${fieldName} must be a non-empty string.`);
    }
    return raw.trim();
}

function assertOptionalString(raw: unknown, fieldName: string): string | undefined {
    if (raw == null) {
        return undefined;
    }
    if (typeof raw !== 'string') {
        throw new RemoteOperationError('INVALID_INPUT', `${fieldName} must be a string.`);
    }
    return raw;
}

function assertValidAudioChannel(raw: unknown): MJNotetakerRecordingShardEntity['AudioChannel'] {
    if (typeof raw !== 'string' || !VALID_AUDIO_CHANNELS.has(raw)) {
        throw new RemoteOperationError('INVALID_INPUT', "AudioChannel must be one of 'Mic', 'System', or 'Mixed'.");
    }
    return raw as MJNotetakerRecordingShardEntity['AudioChannel'];
}

function decodeValidatedShardBase64(raw: unknown): Uint8Array {
    if (typeof raw !== 'string') {
        throw new RemoteOperationError('INVALID_INPUT', 'ShardDataBase64 must be a Base64 string.');
    }
    const trimmed = raw.trim();
    if (!trimmed) {
        throw new RemoteOperationError('INVALID_INPUT', 'ShardDataBase64 is required.');
    }
    if (trimmed.length > MAX_SHARD_BASE64_CHARS) {
        throw new RemoteOperationError(
            'INVALID_INPUT',
            `ShardDataBase64 exceeds the maximum permitted encoded length (${MAX_SHARD_BASE64_CHARS} chars).`
        );
    }
    if (trimmed.length % 4 !== 0 || !STRICT_BASE64_REGEX.test(trimmed)) {
        throw new RemoteOperationError('INVALID_INPUT', 'ShardDataBase64 is not valid Base64.');
    }
    return Base64ToBytes(trimmed);
}

function assertValidParticipants(raw: unknown): ReadonlyArray<NotetakerInitialParticipant> | undefined {
    if (raw == null) {
        return undefined;
    }
    if (!Array.isArray(raw)) {
        throw new RemoteOperationError('INVALID_INPUT', 'Participants must be an array.');
    }
    const validated: NotetakerInitialParticipant[] = [];
    for (const item of raw) {
        if (!item || typeof item !== 'object' || typeof (item as { DisplayName?: unknown }).DisplayName !== 'string') {
            throw new RemoteOperationError('INVALID_INPUT', 'Each participant must include a string DisplayName.');
        }
        const rec = item as NotetakerInitialParticipant;
        validated.push({
            DisplayName: rec.DisplayName,
            Email: assertOptionalString(rec.Email, 'Participants[].Email') ?? null,
            UserID: assertOptionalUuid(rec.UserID, 'Participants[].UserID') ?? null,
            ParticipantEntityID: assertOptionalUuid(rec.ParticipantEntityID, 'Participants[].ParticipantEntityID') ?? null,
            ParticipantRecordID: assertOptionalString(rec.ParticipantRecordID, 'Participants[].ParticipantRecordID') ?? null,
            Role: assertOptionalString(rec.Role, 'Participants[].Role') as NotetakerInitialParticipant['Role'],
            CanRead: Boolean(rec.CanRead),
        });
    }
    return validated;
}

function assertOptionalPreSuppliedSegments(
    raw: unknown
): ReadonlyArray<NotetakerPreSuppliedTranscriptSegment> | undefined {
    if (raw == null) {
        return undefined;
    }
    if (!Array.isArray(raw)) {
        throw new RemoteOperationError('INVALID_INPUT', 'PreSuppliedSegments must be an array.');
    }
    const validated: NotetakerPreSuppliedTranscriptSegment[] = [];
    for (const item of raw) {
        if (!item || typeof item !== 'object') {
            throw new RemoteOperationError('INVALID_INPUT', 'Each pre-supplied segment must be an object.');
        }
        const rec = item as Partial<NotetakerPreSuppliedTranscriptSegment>;
        const text = typeof rec.Text === 'string' ? rec.Text.trim() : '';
        if (!text) {
            continue;
        }
        const startMs = typeof rec.StartMs === 'number' && Number.isFinite(rec.StartMs) && rec.StartMs >= 0
            ? Math.floor(rec.StartMs)
            : 0;
        const endMs = typeof rec.EndMs === 'number' && Number.isFinite(rec.EndMs) && rec.EndMs >= startMs
            ? Math.floor(rec.EndMs)
            : startMs;
        validated.push({
            StartMs: startMs,
            EndMs: endMs,
            Text: text,
            ...(typeof rec.SpeakerLabel === 'string' && rec.SpeakerLabel.trim()
                ? { SpeakerLabel: rec.SpeakerLabel.trim() }
                : {}),
        });
    }
    return validated.length > 0 ? validated : undefined;
}

function parseRequiredIsoDate(raw: unknown, fieldName: string): Date {
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    if (!trimmed) {
        throw new RemoteOperationError('INVALID_INPUT', `${fieldName} must be a valid ISO-8601 date string.`);
    }
    const parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) {
        throw new RemoteOperationError('INVALID_INPUT', `${fieldName} is not a valid ISO-8601 date string.`);
    }
    return parsed;
}

function parseOptionalIsoDate(raw: unknown, fieldName: string): Date | null {
    if (raw == null || raw === '') {
        return null;
    }
    return parseRequiredIsoDate(raw, fieldName);
}

function mapNotetakerError(error: unknown, operationKey: string): never {
    if (error instanceof RemoteOperationError) {
        throw error;
    }
    if (error instanceof NotetakerPolicyError) {
        throw new RemoteOperationError(error.Code, error.message);
    }
    // Log full server-side failure details including stack trace without echoing raw internal errors to callers.
    const detail = error instanceof Error && error.stack
        ? error.stack
        : error instanceof Error
            ? error.message
            : String(error);
    LogError(`${operationKey} failed: ${detail}`);
    throw new RemoteOperationError(
        'ERROR',
        `An internal error occurred while executing '${operationKey}'.`
    );
}

async function resolveNotetakerDriver(
    provider: IMetadataProvider,
    user: UserInfo,
    options: { NotetakerTypeID?: string; NotetakerTypeCode?: string; SessionID?: string }
): Promise<BaseNotetaker> {
    const systemUser = (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? user;
    let typeId = options.NotetakerTypeID;
    const typeCode = options.NotetakerTypeCode;

    if (!typeId && options.SessionID && IsValidUUID(options.SessionID)) {
        const session = await provider.GetEntityObject<MJNotetakerSessionEntity>(NOTETAKER_SESSION_ENTITY, systemUser);
        if (await session.Load(options.SessionID)) {
            typeId = session.NotetakerTypeID;
        }
    }

    let driverClass = 'StandardNotetaker';
    if (typeId || typeCode) {
        try {
            const ntType = await LoadNotetakerTypeRecord(provider, typeId, typeCode, systemUser);
            if (ntType.DriverClass?.trim()) {
                driverClass = ntType.DriverClass.trim();
            }
        } catch {
            // Fall through to StandardNotetaker only when no explicit custom type ID was requested
            if (typeId) {
                throw new RemoteOperationError('INVALID_INPUT', `NotetakerType '${typeId}' was not found.`);
            }
        }
    }

    return BaseNotetaker.ResolveDriver(driverClass, { Provider: provider });
}

/**
 * Server Remote Operation (`Notetaker.StartSession`) exposing {@link BaseNotetaker.StartSession}.
 * Derives the session owner strictly from the authenticated request `user` (never client input)
 * and establishes `ServerOperationScopeManager` write authority for transitioning a session into
 * `'Recording'` (F23).
 */
@RegisterClass(BaseRemotableOperation, NOTETAKER_REMOTE_OPERATION_KEYS.START_SESSION)
export class NotetakerStartSessionOperation extends BaseRemotableOperation<
    NotetakerStartSessionOpInput,
    NotetakerStartSessionOpOutput
> {
    public readonly OperationKey = NOTETAKER_REMOTE_OPERATION_KEYS.START_SESSION;
    public override readonly RequiredScope = NOTETAKER_OPERATION_REQUIRED_SCOPE;
    public override readonly AuthorizedWriteEntities = [
        NOTETAKER_SESSION_ENTITY,
        NOTETAKER_PARTICIPANT_ENTITY,
    ];

    public override get DisallowMagicLinkScope(): boolean {
        return true;
    }

    protected override async Authorize(
        _input: NotetakerStartSessionOpInput,
        user: UserInfo
    ): Promise<boolean> {
        return isAuthenticatedActiveUser(user);
    }

    protected override async InternalExecute(
        input: NotetakerStartSessionOpInput,
        provider: IMetadataProvider,
        user: UserInfo,
        _context: RemoteOpServerContext
    ): Promise<NotetakerStartSessionOpOutput> {
        try {
            await AssertNotetakerEnabledByOrg(provider, user);
            if (!input || typeof input !== 'object') {
                throw new RemoteOperationError('INVALID_INPUT', 'StartSession input object is required.');
            }
            const sessionId = assertOptionalUuid(input.SessionID, 'SessionID');
            const notetakerTypeId = assertOptionalUuid(input.NotetakerTypeID, 'NotetakerTypeID');
            const notetakerTypeCode = assertOptionalString(input.NotetakerTypeCode, 'NotetakerTypeCode');
            const templateId = assertOptionalUuid(input.TemplateID, 'TemplateID') ?? null;
            const hostEntityId = assertOptionalUuid(input.HostEntityID, 'HostEntityID') ?? null;
            const hostRecordId = assertOptionalString(input.HostRecordID, 'HostRecordID') ?? null;
            const calendarEventLinkId = assertOptionalUuid(input.CalendarEventLinkID, 'CalendarEventLinkID') ?? null;
            const title = assertOptionalString(input.Title, 'Title') ?? null;
            const captureSurface = assertOptionalString(input.CaptureSurface, 'CaptureSurface') as
                | MJNotetakerSessionEntity['CaptureSurface']
                | undefined;
            const disclosureMethod = assertRequiredString(
                input.DisclosureMethod,
                'DisclosureMethod'
            ) as MJNotetakerSessionEntity['DisclosureMethod'];
            const audioRetentionPolicy = assertOptionalString(input.AudioRetentionPolicy, 'AudioRetentionPolicy') as
                | MJNotetakerSessionEntity['AudioRetentionPolicy']
                | undefined;
            const visibilityScope = assertOptionalString(input.VisibilityScope, 'VisibilityScope') as
                | MJNotetakerSessionEntity['VisibilityScope']
                | undefined;
            const disclosureNoticeText = assertOptionalString(input.DisclosureNoticeText, 'DisclosureNoticeText') ?? '';
            const disclosurePostedAt = parseRequiredIsoDate(input.DisclosurePostedAt, 'DisclosurePostedAt');
            const audioDeleteAfterAt = parseOptionalIsoDate(input.AudioDeleteAfterAt, 'AudioDeleteAfterAt');
            const participants = assertValidParticipants(input.Participants);
            const driver = await resolveNotetakerDriver(provider, user, {
                NotetakerTypeID: notetakerTypeId,
                NotetakerTypeCode: notetakerTypeCode,
                SessionID: sessionId,
            });
            const session = await driver.StartSession(
                {
                    SessionID: sessionId,
                    Title: title,
                    NotetakerTypeID: notetakerTypeId,
                    NotetakerTypeCode: notetakerTypeCode,
                    TemplateID: templateId,
                    CaptureSurface: captureSurface,
                    HostEntityID: hostEntityId,
                    HostRecordID: hostRecordId,
                    CalendarEventLinkID: calendarEventLinkId,
                    DisclosureMethod: disclosureMethod,
                    DisclosureNoticeText: disclosureNoticeText,
                    DisclosurePostedAt: disclosurePostedAt,
                    AudioRetentionPolicy: audioRetentionPolicy,
                    AudioDeleteAfterAt: audioDeleteAfterAt,
                    VisibilityScope: visibilityScope,
                    Participants: participants,
                    BotJoin: input.BotJoin,
                },
                user
            );
            return {
                SessionID: session.ID,
                OwnerUserID: session.OwnerUserID,
                Status: session.Status,
                DisclosureMethod: session.DisclosureMethod,
                DisclosurePostedAt: session.DisclosurePostedAt
                    ? new Date(session.DisclosurePostedAt).toISOString()
                    : disclosurePostedAt.toISOString(),
                StartedAt: session.StartedAt
                    ? new Date(session.StartedAt).toISOString()
                    : new Date().toISOString(),
                AudioRetentionPolicy: session.AudioRetentionPolicy,
                VisibilityScope: session.VisibilityScope,
            };
        } catch (error) {
            mapNotetakerError(error, this.OperationKey);
        }
    }
}

/**
 * Server Remote Operation (`Notetaker.IngestShard`) exposing {@link BaseNotetaker.IngestShard}.
 * Authenticates ownership strictly from the request `user` and validates `MJOPUS1` shards and
 * disclosure invariants server-side (F23).
 */
@RegisterClass(BaseRemotableOperation, NOTETAKER_REMOTE_OPERATION_KEYS.INGEST_SHARD)
export class NotetakerIngestShardOperation extends BaseRemotableOperation<
    NotetakerIngestShardOpInput,
    NotetakerIngestShardOpOutput
> {
    public readonly OperationKey = NOTETAKER_REMOTE_OPERATION_KEYS.INGEST_SHARD;
    public override readonly RequiredScope = NOTETAKER_OPERATION_REQUIRED_SCOPE;
    public override readonly AuthorizedWriteEntities = [NOTETAKER_SHARD_ENTITY];

    public override get DisallowMagicLinkScope(): boolean {
        return true;
    }

    protected override async Authorize(
        _input: NotetakerIngestShardOpInput,
        user: UserInfo
    ): Promise<boolean> {
        return isAuthenticatedActiveUser(user);
    }

    protected override async InternalExecute(
        input: NotetakerIngestShardOpInput,
        provider: IMetadataProvider,
        user: UserInfo,
        _context: RemoteOpServerContext
    ): Promise<NotetakerIngestShardOpOutput> {
        try {
            await AssertNotetakerEnabledByOrg(provider, user);
            if (!input || typeof input !== 'object') {
                throw new RemoteOperationError('INVALID_INPUT', 'IngestShard input object is required.');
            }
            const sessionId = assertRequiredUuid(input.SessionID, 'SessionID');
            const audioChannel = assertValidAudioChannel(input.AudioChannel);
            const recordedAt = parseRequiredIsoDate(input.RecordedAt, 'RecordedAt');
            const shardBytes = decodeValidatedShardBase64(input.ShardDataBase64);
            const driver = await resolveNotetakerDriver(provider, user, { SessionID: sessionId });
            return await driver.IngestShard(
                {
                    SessionID: sessionId,
                    AudioChannel: audioChannel,
                    ShardBytes: shardBytes,
                    RecordedAt: recordedAt,
                },
                user
            );
        } catch (error) {
            mapNotetakerError(error, this.OperationKey);
        }
    }
}

/**
 * Server Remote Operation (`Notetaker.AppendScratchpadAnchor`) exposing {@link BaseNotetaker.AppendScratchpadAnchor}.
 */
@RegisterClass(BaseRemotableOperation, NOTETAKER_REMOTE_OPERATION_KEYS.APPEND_SCRATCHPAD_ANCHOR)
export class NotetakerAppendScratchpadAnchorOperation extends BaseRemotableOperation<
    NotetakerAppendScratchpadAnchorOpInput,
    NotetakerAppendScratchpadAnchorOpOutput
> {
    public readonly OperationKey = NOTETAKER_REMOTE_OPERATION_KEYS.APPEND_SCRATCHPAD_ANCHOR;
    public override readonly RequiredScope = NOTETAKER_OPERATION_REQUIRED_SCOPE;
    public override readonly AuthorizedWriteEntities = [NOTETAKER_SESSION_ENTITY];

    public override get DisallowMagicLinkScope(): boolean {
        return true;
    }

    protected override async Authorize(
        _input: NotetakerAppendScratchpadAnchorOpInput,
        user: UserInfo
    ): Promise<boolean> {
        return isAuthenticatedActiveUser(user);
    }

    protected override async InternalExecute(
        input: NotetakerAppendScratchpadAnchorOpInput,
        provider: IMetadataProvider,
        user: UserInfo
    ): Promise<NotetakerAppendScratchpadAnchorOpOutput> {
        try {
            await AssertNotetakerEnabledByOrg(provider, user);
            if (!input || typeof input !== 'object') {
                throw new RemoteOperationError('INVALID_INPUT', 'AppendScratchpadAnchor input object is required.');
            }
            const sessionId = assertRequiredUuid(input.SessionID, 'SessionID');
            const noteLine = assertRequiredString(input.NoteLine, 'NoteLine');
            if (typeof input.RecordingOffsetMs !== 'number' || !Number.isFinite(input.RecordingOffsetMs) || input.RecordingOffsetMs < 0) {
                throw new RemoteOperationError('INVALID_INPUT', 'RecordingOffsetMs must be a finite non-negative number.');
            }
            const driver = await resolveNotetakerDriver(provider, user, { SessionID: sessionId });
            return await driver.AppendScratchpadAnchor(
                {
                    SessionID: sessionId,
                    NoteLine: noteLine,
                    RecordingOffsetMs: input.RecordingOffsetMs,
                },
                user
            );
        } catch (error) {
            mapNotetakerError(error, this.OperationKey);
        }
    }
}

/**
 * Server Remote Operation (`Notetaker.FinalizeAndTranscribe`) exposing {@link BaseNotetaker.FinalizeAndTranscribe}.
 */
@RegisterClass(BaseRemotableOperation, NOTETAKER_REMOTE_OPERATION_KEYS.FINALIZE_AND_TRANSCRIBE)
export class NotetakerFinalizeAndTranscribeOperation extends BaseRemotableOperation<
    NotetakerFinalizeAndTranscribeOpInput,
    NotetakerFinalizeAndTranscribeOpOutput
> {
    public readonly OperationKey = NOTETAKER_REMOTE_OPERATION_KEYS.FINALIZE_AND_TRANSCRIBE;
    public override readonly RequiredScope = NOTETAKER_OPERATION_REQUIRED_SCOPE;
    public override readonly AuthorizedWriteEntities = [
        NOTETAKER_SESSION_ENTITY,
        NOTETAKER_SHARD_ENTITY,
        NOTETAKER_TRANSCRIPT_ENTITY,
        NOTETAKER_TRANSCRIPTION_RUN_ENTITY,
        NOTETAKER_TRANSCRIPT_SEGMENT_ENTITY,
    ];

    public override get DisallowMagicLinkScope(): boolean {
        return true;
    }

    protected override async Authorize(
        _input: NotetakerFinalizeAndTranscribeOpInput,
        user: UserInfo
    ): Promise<boolean> {
        return isAuthenticatedActiveUser(user);
    }

    protected override async InternalExecute(
        input: NotetakerFinalizeAndTranscribeOpInput,
        provider: IMetadataProvider,
        user: UserInfo
    ): Promise<NotetakerFinalizeAndTranscribeOpOutput> {
        try {
            await AssertNotetakerEnabledByOrg(provider, user);
            const sessionId = assertRequiredUuid(input?.SessionID, 'SessionID');
            const preSuppliedSegments = assertOptionalPreSuppliedSegments(input?.PreSuppliedSegments);
            const driver = await resolveNotetakerDriver(provider, user, { SessionID: sessionId });
            return await driver.FinalizeAndTranscribe(
                sessionId,
                user,
                preSuppliedSegments ? { PreSuppliedSegments: preSuppliedSegments } : undefined
            );
        } catch (error) {
            mapNotetakerError(error, this.OperationKey);
        }
    }
}

/**
 * Server Remote Operation (`Notetaker.GenerateEnhancedNotes`) exposing {@link BaseNotetaker.GenerateEnhancedNotes}.
 */
@RegisterClass(BaseRemotableOperation, NOTETAKER_REMOTE_OPERATION_KEYS.GENERATE_ENHANCED_NOTES)
export class NotetakerGenerateEnhancedNotesOperation extends BaseRemotableOperation<
    NotetakerGenerateEnhancedNotesOpInput,
    NotetakerGenerateEnhancedNotesOpOutput
> {
    public readonly OperationKey = NOTETAKER_REMOTE_OPERATION_KEYS.GENERATE_ENHANCED_NOTES;
    public override readonly RequiredScope = NOTETAKER_OPERATION_REQUIRED_SCOPE;
    public override readonly AuthorizedWriteEntities = [
        NOTETAKER_SESSION_ENTITY,
        NOTETAKER_NOTE_ENTITY,
    ];

    public override get DisallowMagicLinkScope(): boolean {
        return true;
    }

    protected override async Authorize(
        _input: NotetakerGenerateEnhancedNotesOpInput,
        user: UserInfo
    ): Promise<boolean> {
        return isAuthenticatedActiveUser(user);
    }

    protected override async InternalExecute(
        input: NotetakerGenerateEnhancedNotesOpInput,
        provider: IMetadataProvider,
        user: UserInfo
    ): Promise<NotetakerGenerateEnhancedNotesOpOutput> {
        try {
            await AssertNotetakerEnabledByOrg(provider, user);
            if (!input || typeof input !== 'object') {
                throw new RemoteOperationError('INVALID_INPUT', 'GenerateEnhancedNotes input object is required.');
            }
            const sessionId = assertRequiredUuid(input.SessionID, 'SessionID');
            const templateId = assertOptionalUuid(input.TemplateID, 'TemplateID') ?? null;
            const kind = assertOptionalString(input.Kind, 'Kind') as MJNotetakerNoteEntity['Kind'] | undefined;
            const title = assertOptionalString(input.Title, 'Title') ?? null;
            const liveAgentSessionId = assertOptionalUuid(input.LiveAgentSessionID, 'LiveAgentSessionID') ?? null;
            const driver = await resolveNotetakerDriver(provider, user, { SessionID: sessionId });
            return await driver.GenerateEnhancedNotes(
                {
                    SessionID: sessionId,
                    TemplateID: templateId,
                    Kind: kind,
                    Title: title,
                    LiveAgentSessionID: liveAgentSessionId,
                },
                user
            );
        } catch (error) {
            mapNotetakerError(error, this.OperationKey);
        }
    }
}

/**
 * Server Remote Operation (`Notetaker.PublishNoteToArtifact`) exposing {@link BaseNotetaker.PublishNoteToArtifact}.
 */
@RegisterClass(BaseRemotableOperation, NOTETAKER_REMOTE_OPERATION_KEYS.PUBLISH_NOTE_TO_ARTIFACT)
export class NotetakerPublishNoteToArtifactOperation extends BaseRemotableOperation<
    NotetakerPublishNoteToArtifactOpInput,
    NotetakerPublishNoteToArtifactOpOutput
> {
    public readonly OperationKey = NOTETAKER_REMOTE_OPERATION_KEYS.PUBLISH_NOTE_TO_ARTIFACT;
    public override readonly RequiredScope = NOTETAKER_OPERATION_REQUIRED_SCOPE;
    public override readonly AuthorizedWriteEntities = [
        NOTETAKER_NOTE_ENTITY,
        'MJ: Artifacts',
        'MJ: Artifact Versions',
    ];

    public override get DisallowMagicLinkScope(): boolean {
        return true;
    }

    protected override async Authorize(
        _input: NotetakerPublishNoteToArtifactOpInput,
        user: UserInfo
    ): Promise<boolean> {
        return isAuthenticatedActiveUser(user);
    }

    protected override async InternalExecute(
        input: NotetakerPublishNoteToArtifactOpInput,
        provider: IMetadataProvider,
        user: UserInfo
    ): Promise<NotetakerPublishNoteToArtifactOpOutput> {
        try {
            await AssertNotetakerEnabledByOrg(provider, user);
            const noteId = assertRequiredUuid(input?.NoteID, 'NoteID');
            const systemUser = (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? user;
            const note = await provider.GetEntityObject<MJNotetakerNoteEntity>(NOTETAKER_NOTE_ENTITY, systemUser);
            const sessionId = (await note.Load(noteId)) ? note.NotetakerSessionID : undefined;
            const driver = await resolveNotetakerDriver(provider, user, { SessionID: sessionId });
            return await driver.PublishNoteToArtifact(noteId, user);
        } catch (error) {
            mapNotetakerError(error, this.OperationKey);
        }
    }
}

/**
 * Server Remote Operation (`Notetaker.AttachLiveAgentSession`) linking an owned Live Call Agent
 * session onto an active (`Recording`/`Paused`) Notetaker session.
 */
@RegisterClass(BaseRemotableOperation, NOTETAKER_REMOTE_OPERATION_KEYS.ATTACH_LIVE_AGENT_SESSION)
export class NotetakerAttachLiveAgentSessionOperation extends BaseRemotableOperation<
    NotetakerAttachLiveAgentSessionOpInput,
    NotetakerAttachLiveAgentSessionOpOutput
> {
    public readonly OperationKey = NOTETAKER_REMOTE_OPERATION_KEYS.ATTACH_LIVE_AGENT_SESSION;
    public override readonly RequiredScope = NOTETAKER_OPERATION_REQUIRED_SCOPE;
    public override readonly AuthorizedWriteEntities = [NOTETAKER_SESSION_ENTITY];

    public override get DisallowMagicLinkScope(): boolean {
        return true;
    }

    protected override async Authorize(
        _input: NotetakerAttachLiveAgentSessionOpInput,
        user: UserInfo,
    ): Promise<boolean> {
        return isAuthenticatedActiveUser(user);
    }

    protected override async InternalExecute(
        input: NotetakerAttachLiveAgentSessionOpInput,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<NotetakerAttachLiveAgentSessionOpOutput> {
        try {
            await AssertNotetakerLiveCallAgentEnabledByOrg(provider, user);
            if (!input || typeof input !== 'object') {
                throw new RemoteOperationError('INVALID_INPUT', 'AttachLiveAgentSession input object is required.');
            }
            const sessionId = assertRequiredUuid(input.SessionID, 'SessionID');
            const liveAgentSessionId = assertRequiredUuid(input.LiveAgentSessionID, 'LiveAgentSessionID');
            const driver = await resolveNotetakerDriver(provider, user, { SessionID: sessionId });
            return await driver.AttachLiveAgentSession(
                { SessionID: sessionId, LiveAgentSessionID: liveAgentSessionId },
                user,
            );
        } catch (error) {
            mapNotetakerError(error, this.OperationKey);
        }
    }
}

/**
 * Tree-shaking anchor ensuring all `Notetaker.*` Remote Operations are registered in `ClassFactory`.
 */
export function LoadNotetakerRemoteOperations(): void {
    void NotetakerStartSessionOperation;
    void NotetakerIngestShardOperation;
    void NotetakerAppendScratchpadAnchorOperation;
    void NotetakerAttachLiveAgentSessionOperation;
    void NotetakerFinalizeAndTranscribeOperation;
    void NotetakerGenerateEnhancedNotesOperation;
    void NotetakerPublishNoteToArtifactOperation;
}
