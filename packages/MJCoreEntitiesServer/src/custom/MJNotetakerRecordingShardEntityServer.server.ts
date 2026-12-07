import {
    BaseEntity,
    BaseEntityResult,
    EntitySaveOptions,
    IMetadataProvider,
    LogError,
    RunView,
    UserInfo,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
    WellKnownUserSource,
} from '@memberjunction/core';
import { EscapeSQLString, RegisterClass, TryBase64ToBytes, UUIDsEqual } from '@memberjunction/global';
import {
    MJNotetakerRecordingShardEntity,
    MJNotetakerSessionEntity,
    MJNotetakerTypeEntity,
    MJNotetakerTypeEntity_INotetakerConfiguration,
} from '@memberjunction/core-entities';

/**
 * Maximum permitted byte size per ephemeral recording shard (`2 MiB`, matching
 * `CK_NotetakerRecordingShard_Bytes` in SQL Server and PostgreSQL).
 */
export const MAX_NOTETAKER_RECORDING_SHARD_BYTES = 2 * 1024 * 1024;

/**
 * Default failure-path retry retention window (24 hours). When transcription fails,
 * shards remain available for automated/manual retry until `FailedShardRetentionUntil`,
 * after which the retention janitor purges them and stamps `ShardsPurgedAt`.
 */
export const DEFAULT_FAILED_SHARD_RETRY_HOURS = 24;

/** Maximum positive client clock skew (5 minutes) permitted on shard `RecordedAt` relative to server time (F26). */
export const MAX_SHARD_FUTURE_CLOCK_SKEW_MS = 5 * 60 * 1000;

/** Milliseconds per hour (60 min * 60 sec * 1000 ms) for computing shard retention deadlines. */
const MILLISECONDS_PER_HOUR = 60 * 60 * 1000;

/**
 * Result of purging ephemeral recording shards for a `MJ: Notetaker Sessions` record.
 */
export interface NotetakerShardPurgeResult {
    readonly SessionID: string;
    readonly PurgedShardCount: number;
    readonly PurgedAt: Date;
}

/**
 * Pure validation helper enforcing all cross-table recording-shard invariants:
 * 1. Shard byte size is strictly within `(0, MAX_NOTETAKER_RECORDING_SHARD_BYTES]` (and matches `Data` bytes if present).
 * 2. Parent `NotetakerSession` exists and is not `Preparing` or `Cancelled`.
 * 3. Parent `NotetakerSession` has both `DisclosurePostedAt` and `DisclosureMethod` recorded.
 * 4. Organization policy (`allowedDisclosureMethods` and `maxShardBytes`) is read STRICTLY from the
 *    server/admin-owned `NotetakerType.DefaultConfigurationObject` (or org settings) — NEVER from
 *    user-writable `NotetakerSession.ConfigurationJSON` (B3).
 * 5. `shard.RecordedAt >= parent.DisclosurePostedAt` (covers offline mobile capture synced after reconnect).
 * 6. Non-System callers must match `parent.OwnerUserID`.
 */
export function ValidateNotetakerRecordingShardAgainstSession(params: {
    shardBytes: number | null | undefined;
    shardDataBase64: string | null | undefined;
    shardRecordedAt: Date | string | null | undefined;
    parentSession: Pick<
        MJNotetakerSessionEntity,
        'ID' | 'OwnerUserID' | 'Status' | 'DisclosureMethod' | 'DisclosurePostedAt'
    > | null;
    notetakerTypeConfig?: MJNotetakerTypeEntity_INotetakerConfiguration | null;
    contextUser: UserInfo | null | undefined;
    isSystemUser: boolean;
    now?: Date;
}): string | null {
    const {
        shardBytes,
        shardDataBase64,
        shardRecordedAt,
        parentSession,
        notetakerTypeConfig,
        contextUser,
        isSystemUser,
        now,
    } = params;

    if (shardBytes == null || shardBytes <= 0 || shardBytes > MAX_NOTETAKER_RECORDING_SHARD_BYTES) {
        return `Recording shard size must be between 1 and ${MAX_NOTETAKER_RECORDING_SHARD_BYTES} bytes (2 MiB).`;
    }

    if (shardDataBase64 != null && shardDataBase64.length > 0) {
        const decoded = TryBase64ToBytes(shardDataBase64);
        if (!decoded) {
            return 'Recording shard Data must be a valid base64-encoded binary payload.';
        }
        const decodedLen = decoded.byteLength;
        if (decodedLen > MAX_NOTETAKER_RECORDING_SHARD_BYTES) {
            return `Recording shard payload exceeds maximum size of ${MAX_NOTETAKER_RECORDING_SHARD_BYTES} bytes (2 MiB).`;
        }
        if (decodedLen !== shardBytes) {
            return `Recording shard Bytes (${shardBytes}) does not match decoded Data length (${decodedLen}).`;
        }
    }

    if (!parentSession) {
        return 'Parent notetaker session was not found.';
    }

    // F24: Fail closed whenever a non-System caller lacks an authenticated user context.
    if (!isSystemUser) {
        if (!contextUser || !contextUser.ID?.trim()) {
            return 'Authenticated user context is required to upload recording shards.';
        }
        if (!UUIDsEqual(parentSession.OwnerUserID, contextUser.ID)) {
            return 'Only the owner of the notetaker session can upload recording shards.';
        }
    }

    if (parentSession.Status === 'Preparing' || parentSession.Status === 'Cancelled') {
        return `Cannot store recording shards while the notetaker session status is '${parentSession.Status}'.`;
    }

    if (!parentSession.DisclosurePostedAt || !parentSession.DisclosureMethod) {
        return 'Mandatory disclosure must be recorded on the notetaker session before recording shards are accepted.';
    }

    const allowedMethods = notetakerTypeConfig?.allowedDisclosureMethods;
    if (Array.isArray(allowedMethods) && allowedMethods.length > 0) {
        if (!allowedMethods.includes(parentSession.DisclosureMethod)) {
            return `Disclosure method '${parentSession.DisclosureMethod}' is disallowed by organization policy.`;
        }
    }

    const maxConfigBytes = notetakerTypeConfig?.maxShardBytes;
    if (typeof maxConfigBytes === 'number' && maxConfigBytes > 0 && shardBytes > maxConfigBytes) {
        return `Recording shard size (${shardBytes}) exceeds organization maxShardBytes limit (${maxConfigBytes}).`;
    }

    const disclosureMs = toEpochMs(parentSession.DisclosurePostedAt);
    const recordedMs = toEpochMs(shardRecordedAt);
    if (disclosureMs == null || recordedMs == null) {
        return 'Both session DisclosurePostedAt and shard RecordedAt timestamps must be valid dates.';
    }
    if (recordedMs < disclosureMs) {
        return 'Recording shard RecordedAt timestamp cannot precede the session DisclosurePostedAt timestamp.';
    }
    const serverNowMs = (now ?? new Date()).getTime();
    if (recordedMs > serverNowMs + MAX_SHARD_FUTURE_CLOCK_SKEW_MS) {
        return 'Recording shard RecordedAt timestamp exceeds allowed future clock skew relative to server time.';
    }

    return null;
}

function toEpochMs(value: Date | string | null | undefined): number | null {
    if (value == null) {
        return null;
    }
    const ms = value instanceof Date ? value.getTime() : Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
}

/**
 * Marks a `MJ: Notetaker Sessions` record as failed during transcription and sets the explicit
 * failure-path retry retention window (`FailedShardRetentionUntil`, defaulting to 24 hours) so
 * ephemeral shards can be retried before the janitor purges them.
 */
export function ComputeFailedShardRetentionUntil(
    failedAt: Date = new Date(),
    retryHours: number = DEFAULT_FAILED_SHARD_RETRY_HOURS
): Date {
    const safeHours = Number.isFinite(retryHours) && retryHours > 0 ? retryHours : DEFAULT_FAILED_SHARD_RETRY_HOURS;
    return new Date(failedAt.getTime() + safeHours * MILLISECONDS_PER_HOUR);
}

/**
 * Purges all ephemeral `MJ: Notetaker Recording Shards` rows for a session and stamps `ShardsPurgedAt`
 * on the parent `MJ: Notetaker Sessions` record. Used both for immediate post-transcription purge under
 * default `Delete After Transcription` retention and for janitor purge after `FailedShardRetentionUntil`
 * expires on the failure path.
 */
export async function PurgeNotetakerSessionShards(
    provider: IMetadataProvider,
    session: MJNotetakerSessionEntity,
    contextUser: UserInfo,
    now: Date = new Date()
): Promise<NotetakerShardPurgeResult> {
    const rv = RunView.FromMetadataProvider(provider);
    const shardResult = await rv.RunView<MJNotetakerRecordingShardEntity>(
        {
            EntityName: 'MJ: Notetaker Recording Shards',
            ExtraFilter: `NotetakerSessionID='${EscapeSQLString(session.ID)}'`,
            ResultType: 'entity_object',
        },
        contextUser
    );
    if (!shardResult.Success) {
        throw new Error(
            `Failed to load recording shards for purge on session ${session.ID}: ${shardResult.ErrorMessage}`
        );
    }

    let purgedCount = 0;
    for (const shard of shardResult.Results) {
        const deleted = await shard.Delete();
        if (!deleted) {
            throw new Error(
                `Failed to delete recording shard ${shard.ID} for session ${session.ID}: ${
                    shard.LatestResult?.CompleteMessage ?? 'unknown error'
                }`
            );
        }
        purgedCount++;
    }

    session.ShardsPurgedAt = now;
    const saved = await session.Save();
    if (!saved) {
        throw new Error(
            `Failed to stamp ShardsPurgedAt on session ${session.ID}: ${
                session.LatestResult?.CompleteMessage ?? 'unknown error'
            }`
        );
    }

    return {
        SessionID: session.ID,
        PurgedShardCount: purgedCount,
        PurgedAt: now,
    };
}

/**
 * Server-side entity subclass for `MJ: Notetaker Recording Shards` enforcing cross-table
 * disclosure-before-recording invariants on every create/update path (including generated
 * GraphQL mutations and offline mobile shard sync).
 */
@RegisterClass(BaseEntity, 'MJ: Notetaker Recording Shards')
export class MJNotetakerRecordingShardEntityServer extends MJNotetakerRecordingShardEntity {
    public override get EnforceSyncValidateOnTransactionVariable(): boolean {
        return true;
    }

    /**
     * Overrides the generated `ValidateDataLengthMatchesBytes` check because `Data` is a binary
     * (`varbinary(MAX)` / `BYTEA`) column represented as a base64 string on `BaseEntity`: `Bytes`
     * must equal the decoded byte length (matching DB CHECK `DATALENGTH(Data) = Bytes` /
     * `octet_length("Data") = "Bytes"`), not the base64 character length (`this.Data.length`).
     */
    public override ValidateDataLengthMatchesBytes(result: ValidationResult): void {
        if (this.Data == null || this.Bytes == null) {
            return;
        }
        const decoded = TryBase64ToBytes(this.Data);
        if (decoded === null) {
            // BaseEntity.Validate() already records an invalid-base64 error on the Data field.
            return;
        }
        if (decoded.byteLength !== this.Bytes) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'Bytes',
                    'The byte count must match the actual length of the audio data.',
                    this.Bytes,
                    ValidationErrorType.Failure
                )
            );
        }
    }

    public override Validate(): ValidationResult {
        const result = super.Validate();
        if (!this.NotetakerSessionID) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'NotetakerSessionID',
                    'NotetakerSessionID is required for recording shards.',
                    this.NotetakerSessionID,
                    ValidationErrorType.Failure
                )
            );
        }
        const user = this.resolveActingUser();
        if (!user || !user.ID?.trim()) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'NotetakerSessionID',
                    'Authenticated user context is required to create or update a recording shard.',
                    this.NotetakerSessionID,
                    ValidationErrorType.Failure
                )
            );
        }
        result.Success = result.Success && result.Errors.length === 0;
        return result;
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        const result = await super.ValidateAsync();
        const provider = this.ProviderToUse as unknown as IMetadataProvider | undefined;
        const refusal = await this.validateShardSave(provider);
        if (refusal) {
            result.Errors.push(
                new ValidationErrorInfo('NotetakerSessionID', refusal, this.NotetakerSessionID, ValidationErrorType.Failure)
            );
        }
        result.Success = result.Success && result.Errors.length === 0;
        return result;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const provider = this.ProviderToUse as unknown as IMetadataProvider | undefined;
        const refusal = await this.validateShardSave(provider);
        if (refusal) {
            this.recordDenied(refusal, this.IsSaved ? 'update' : 'create');
            return false;
        }
        return super.Save(options);
    }

    private resolveActingUser(): UserInfo | undefined {
        return this.ActiveUser ?? this.ContextCurrentUser ?? undefined;
    }

    private async validateShardSave(provider: IMetadataProvider | undefined): Promise<string | null> {
        if (!this.NotetakerSessionID) {
            return 'NotetakerSessionID is required for recording shards.';
        }

        // F24: Missing user context MUST fail closed — never treat as System.
        const user = this.resolveActingUser();
        if (!user || !user.ID?.trim()) {
            return 'Authenticated user context is required to create or update a recording shard.';
        }
        const isSystemUser = WellKnownUserSource.Instance.IsSystemUser(user);

        if (!provider) {
            return 'Metadata provider is unavailable to verify parent notetaker session disclosure state.';
        }

        try {
            const lookupUser = (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? user;
            const session = await provider.GetEntityObject<MJNotetakerSessionEntity>(
                'MJ: Notetaker Sessions',
                lookupUser
            );
            const loaded = await session.Load(this.NotetakerSessionID);
            let typeConfig: MJNotetakerTypeEntity_INotetakerConfiguration | null = null;
            if (loaded && session.NotetakerTypeID) {
                const ntType = await provider.GetEntityObject<MJNotetakerTypeEntity>(
                    'MJ: Notetaker Types',
                    lookupUser
                );
                const typeLoaded = await ntType.Load(session.NotetakerTypeID);
                if (typeLoaded) {
                    typeConfig = ntType.DefaultConfigurationObject ?? null;
                }
            }
            return ValidateNotetakerRecordingShardAgainstSession({
                shardBytes: this.Bytes,
                shardDataBase64: this.Data,
                shardRecordedAt: this.RecordedAt,
                parentSession: loaded ? session : null,
                notetakerTypeConfig: typeConfig,
                contextUser: user,
                isSystemUser,
            });
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            LogError(
                `MJNotetakerRecordingShardEntityServer.validateShardSave failed closed on session ${this.NotetakerSessionID}: ${msg}`
            );
            return 'Unable to verify parent notetaker session disclosure state.';
        }
    }

    private recordDenied(message: string, type: 'create' | 'update'): void {
        const result = new BaseEntityResult();
        result.Success = false;
        result.Type = type;
        result.Message = message;
        result.StartedAt = new Date();
        result.EndedAt = new Date();
        this.RegisterResultHistoryEntry(result);
    }
}
