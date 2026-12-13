import { BaseEntity, DatabaseProviderBase, IMetadataProvider, LogError, LogStatus, ProviderType, UserInfo } from '@memberjunction/core';
import {
    MJArtifactEntity,
    MJArtifactVersionEntity,
    MJConversationDetailArtifactEntity,
    MJConversationDetailEntityExtended,
} from '@memberjunction/core-entities';

/** Default maximum number of retry attempts after a transient database failure while saving an artifact record. */
export const DEFAULT_ARTIFACT_SAVE_MAX_RETRIES = 3;

/** Base backoff delays (ms) per retry attempt before jitter; clears brief lock/deadlock contention cleanly. */
export const DEFAULT_ARTIFACT_SAVE_BACKOFF_MS: readonly number[] = Object.freeze([50, 150, 350]);

/** Upper bound of random jitter ratio (+0%..+50% of base delay) to prevent synchronized retry storms. */
const ARTIFACT_SAVE_JITTER_RATIO = 0.5;

/** SQL Server transient error numbers safe to retry on idempotent single-entity saves (1205 = deadlock victim, 1222 = lock timeout). */
const SQL_SERVER_TRANSIENT_ERROR_NUMBERS: ReadonlySet<number> = new Set([1205, 1222]);

/** Driver / SQLSTATE codes representing transient deadlocks, serialization conflicts, or dropped connections. */
const TRANSIENT_ERROR_CODES: ReadonlySet<string> = new Set([
    '40P01',       // PostgreSQL deadlock_detected
    '40001',       // PostgreSQL serialization_failure
    'ESOCKET',     // mssql/tedious socket failure
    'ECONNRESET',  // TCP connection reset
    'ETIMEDOUT',   // network/socket timeout
    'ECONNREFUSED',
]);

const TRANSIENT_MESSAGE_PATTERNS: readonly RegExp[] = [
    /deadlock victim/i,
    /was deadlocked on\b/i,
    /\b(?:error|msg)\s+1205\b/i,
    /deadlock detected/i,
    /could not serialize access/i,
    /lock request time out period exceeded/i,
    /connection lost/i,
    /connection closed/i,
    /socket hang up/i,
    /not the Final state/i,
    /not the SentClientRequest state/i,
];

/** Structural view of errors surfaced by database drivers or wrapped inside `BaseEntityResult`. */
interface TransientErrorCandidate {
    number?: number | string;
    code?: string | number;
    message?: string;
    Message?: string;
    CompleteMessage?: string;
    info?: TransientErrorCandidate | Error | null;
    originalError?: TransientErrorCandidate | Error | null;
    precedingErrors?: ReadonlyArray<TransientErrorCandidate | Error | null>;
    cause?: TransientErrorCandidate | Error | null;
}

/** Configuration options for artifact persistence retry helpers. */
export interface ArtifactSaveRetryOptions {
    /** Maximum retry attempts after the initial failure (defaults to {@link DEFAULT_ARTIFACT_SAVE_MAX_RETRIES}). */
    MaxRetries?: number;
    /** Base backoff delays in milliseconds (defaults to {@link DEFAULT_ARTIFACT_SAVE_BACKOFF_MS}). */
    BackoffMs?: readonly number[];
    /** Descriptive label included in structured retry logs. */
    OperationLabel?: string;
    /** Optional delay implementation (defaults to `setTimeout`), injectable for deterministic tests. */
    DelayFn?: (delayMs: number) => Promise<void>;
    /** Optional RNG returning `[0, 1)` (defaults to `Math.random`), injectable for deterministic tests. */
    RandomFn?: () => number;
    /** Optional hook invoked right before sleeping for a retry attempt. */
    OnRetry?: (attempt: number, maxRetries: number, delayMs: number, reason: string) => void;
}

function stripEchoedQuery(message: string): string {
    const queryEchoIdx = message.indexOf('\n    Query:');
    return queryEchoIdx >= 0 ? message.slice(0, queryEchoIdx) : message;
}

function matchesTransientMessage(message: string): boolean {
    const serverText = stripEchoedQuery(message);
    return TRANSIENT_MESSAGE_PATTERNS.some((pattern) => pattern.test(serverText));
}

function isTransientNumber(value: unknown): boolean {
    if (typeof value === 'number') {
        return SQL_SERVER_TRANSIENT_ERROR_NUMBERS.has(value);
    }
    if (typeof value === 'string') {
        const parsed = Number(value);
        return Number.isInteger(parsed) && SQL_SERVER_TRANSIENT_ERROR_NUMBERS.has(parsed);
    }
    return false;
}

function isTransientErrorInternal(error: unknown, visited: WeakSet<object>): boolean {
    if (error === null || error === undefined) {
        return false;
    }
    if (typeof error === 'string') {
        return matchesTransientMessage(error);
    }
    if (typeof error !== 'object') {
        return false;
    }
    if (visited.has(error)) {
        return false;
    }
    visited.add(error);

    const candidate = error as TransientErrorCandidate;
    if (isTransientNumber(candidate.number)) {
        return true;
    }
    if (typeof candidate.code === 'string' && TRANSIENT_ERROR_CODES.has(candidate.code.toUpperCase())) {
        return true;
    }
    const textFields = [candidate.message, candidate.CompleteMessage, candidate.Message];
    for (const text of textFields) {
        if (typeof text === 'string' && matchesTransientMessage(text)) {
            return true;
        }
    }
    if (candidate.info && isTransientErrorInternal(candidate.info, visited)) {
        return true;
    }
    if (candidate.originalError && isTransientErrorInternal(candidate.originalError, visited)) {
        return true;
    }
    if (candidate.cause && isTransientErrorInternal(candidate.cause, visited)) {
        return true;
    }
    if (Array.isArray(candidate.precedingErrors)) {
        for (const preceding of candidate.precedingErrors) {
            if (isTransientErrorInternal(preceding, visited)) {
                return true;
            }
        }
    }
    return false;
}

/**
 * Returns `true` when `error` (an exception, `BaseEntityResult`, or failure message string) indicates
 * a transient database deadlock, lock timeout, serialization conflict, or dropped connection that is
 * safe to retry with backoff.
 */
export function IsTransientArtifactSaveError(error: unknown): boolean {
    return isTransientErrorInternal(error, new WeakSet<object>());
}

/**
 * Extracts the fullest available failure message from a `BaseEntity` after `Save()` returns `false`.
 */
export function ExtractEntitySaveFailureReason(entity: Pick<BaseEntity, 'LatestResult'>): string {
    return (
        entity.LatestResult?.CompleteMessage?.trim() ||
        entity.LatestResult?.Message?.trim() ||
        'no error message reported'
    );
}

/**
 * Computes the jittered backoff delay in milliseconds for zero-based `retryIndex`.
 */
export function ComputeArtifactSaveRetryDelayMs(
    retryIndex: number,
    backoffMs: readonly number[] = DEFAULT_ARTIFACT_SAVE_BACKOFF_MS,
    randomFn: () => number = Math.random
): number {
    const schedule = backoffMs.length > 0 ? backoffMs : DEFAULT_ARTIFACT_SAVE_BACKOFF_MS;
    const clampedIndex = Math.max(0, Math.min(retryIndex, schedule.length - 1));
    const baseMs = Math.max(0, schedule[clampedIndex]);
    const rawRandom = randomFn();
    const unitRandom = Number.isFinite(rawRandom) ? Math.max(0, Math.min(1, rawRandom)) : 0;
    return Math.round(baseMs * (1 + unitRandom * ARTIFACT_SAVE_JITTER_RATIO));
}

function defaultDelay(delayMs: number): Promise<void> {
    return new Promise<void>((resolve) => {
        setTimeout(resolve, delayMs);
    });
}

function summarizeReason(error: unknown): string {
    if (error instanceof Error) {
        return stripEchoedQuery(error.message).replace(/\s+/g, ' ').trim();
    }
    if (typeof error === 'string') {
        return stripEchoedQuery(error).replace(/\s+/g, ' ').trim();
    }
    return String(error);
}

/**
 * Executes an async artifact persistence unit with bounded jittered backoff on transient database errors.
 */
export async function ExecuteWithArtifactSaveRetry<T>(
    operation: (attemptIndex: number) => Promise<T>,
    options?: ArtifactSaveRetryOptions
): Promise<T> {
    const maxRetries = Math.max(0, options?.MaxRetries ?? DEFAULT_ARTIFACT_SAVE_MAX_RETRIES);
    const backoffMs = options?.BackoffMs ?? DEFAULT_ARTIFACT_SAVE_BACKOFF_MS;
    const delayFn = options?.DelayFn ?? defaultDelay;
    const randomFn = options?.RandomFn ?? Math.random;
    const label = options?.OperationLabel ?? 'artifact persistence';

    let attempt = 0;
    while (true) {
        try {
            return await operation(attempt);
        } catch (error: unknown) {
            if (attempt >= maxRetries || !IsTransientArtifactSaveError(error)) {
                throw error;
            }
            const delayMs = ComputeArtifactSaveRetryDelayMs(attempt, backoffMs, randomFn);
            const retryNumber = attempt + 1;
            const reason = summarizeReason(error);
            if (options?.OnRetry) {
                options.OnRetry(retryNumber, maxRetries, delayMs, reason);
            } else {
                LogStatus(
                    `[AgentRunner] Transient DB failure during ${label}; ` +
                    `retrying attempt ${retryNumber}/${maxRetries} after ${delayMs}ms. Reason: ${reason}`
                );
            }
            await delayFn(delayMs);
            attempt++;
        }
    }
}

/**
 * Saves a single `BaseEntity` record with bounded jittered retry on transient DB failures,
 * handling both `Save()` returning `false` (inspecting `LatestResult.CompleteMessage` / `.Message`)
 * and `Save()` throwing a transient driver exception.
 */
export async function SaveEntityWithTransientRetry(
    entity: Pick<BaseEntity, 'Save' | 'LatestResult'>,
    failurePrefix: string,
    options?: ArtifactSaveRetryOptions
): Promise<void> {
    await ExecuteWithArtifactSaveRetry(async () => {
        const saved = await entity.Save();
        if (!saved) {
            const reason = ExtractEntitySaveFailureReason(entity);
            const err = new Error(`${failurePrefix}: ${reason}`);
            if (entity.LatestResult && IsTransientArtifactSaveError(entity.LatestResult)) {
                (err as Error & { cause?: unknown }).cause = entity.LatestResult;
            }
            throw err;
        }
    }, options);
}

/** Input parameters for {@link PersistArtifactWithVersionResilient}. */
export interface PersistArtifactWithVersionInput {
    ArtifactTypeId: string;
    MimeType: string;
    FileName: string;
    SizeBytes: number | undefined;
    ConversationDetailId: string;
    ContextUser: UserInfo;
    Provider: IMetadataProvider;
    SetVersionFields: (version: MJArtifactVersionEntity) => void;
    Visibility?: MJArtifactEntity['Visibility'];
    Label: string;
}

/** Result returned by {@link PersistArtifactWithVersionResilient}. */
export interface PersistedArtifactTuple {
    ArtifactId: string;
    VersionId: string;
    VersionNumber: number;
}

async function createArtifactTriple(
    input: PersistArtifactWithVersionInput,
    retryPerStep: boolean
): Promise<PersistedArtifactTuple> {
    const { ArtifactTypeId, MimeType, FileName, SizeBytes, ConversationDetailId, ContextUser, Provider, SetVersionFields, Visibility, Label } = input;
    const artifact = await Provider.GetEntityObject<MJArtifactEntity>('MJ: Artifacts', ContextUser);
    artifact.Name = FileName;
    artifact.TypeID = ArtifactTypeId;
    artifact.UserID = ContextUser.ID;
    artifact.Visibility = Visibility ?? 'Always';
    if (retryPerStep) {
        await SaveEntityWithTransientRetry(artifact, `Failed to save artifact for ${Label}: ${FileName}`, {
            OperationLabel: `save ${Label} artifact header ("${FileName}")`,
        });
    } else if (!(await artifact.Save())) {
        throw new Error(`Failed to save artifact for ${Label}: ${FileName} (${ExtractEntitySaveFailureReason(artifact)})`);
    }

    const version = await Provider.GetEntityObject<MJArtifactVersionEntity>('MJ: Artifact Versions', ContextUser);
    version.ArtifactID = artifact.ID;
    version.VersionNumber = 1;
    version.MimeType = MimeType;
    version.FileName = FileName;
    version.UserID = ContextUser.ID;
    if (SizeBytes !== undefined) {
        version.ContentSizeBytes = SizeBytes;
    }
    SetVersionFields(version);
    if (retryPerStep) {
        await SaveEntityWithTransientRetry(version, `Failed to save artifact version for ${Label}: ${FileName}`, {
            OperationLabel: `save ${Label} artifact version for artifact ${artifact.ID}`,
        });
    } else if (!(await version.Save())) {
        throw new Error(`Failed to save artifact version for ${Label}: ${FileName} (${ExtractEntitySaveFailureReason(version)})`);
    }

    const junction = await Provider.GetEntityObject<MJConversationDetailArtifactEntity>(
        'MJ: Conversation Detail Artifacts',
        ContextUser
    );
    junction.ConversationDetailID = ConversationDetailId;
    junction.ArtifactVersionID = version.ID;
    junction.Direction = 'Output';
    if (retryPerStep) {
        await SaveEntityWithTransientRetry(junction, `Failed to link ${Label} artifact to conversation detail: ${ConversationDetailId}`, {
            OperationLabel: `link ${Label} artifact ${artifact.ID} version ${version.ID} to conversation detail ${ConversationDetailId}`,
        });
    } else if (!(await junction.Save())) {
        throw new Error(`Failed to link ${Label} artifact to conversation detail: ${ConversationDetailId} (${ExtractEntitySaveFailureReason(junction)})`);
    }

    LogStatus(`Created ${Label} artifact: ${FileName} (${MimeType}) → artifact ${artifact.ID}, version ${version.ID}`);
    return { ArtifactId: artifact.ID, VersionId: version.ID, VersionNumber: version.VersionNumber };
}

/**
 * Persists an `Artifact` + `ArtifactVersion` + `ConversationDetailArtifact` triple with deadlock resilience:
 * - On database providers, wraps the 3 saves in a direct transaction; when owning the outermost transaction
 *   (`TransactionDepth === 0`), rolls back and retries the entire unit on transient DB deadlocks so zero
 *   orphaned rows are left behind. Inside an outer transaction (`TransactionDepth > 0`), propagates immediately.
 * - On non-database providers, retries each step independently, reusing already-saved IDs without duplication.
 */
export async function PersistArtifactWithVersionResilient(
    input: PersistArtifactWithVersionInput
): Promise<PersistedArtifactTuple> {
    const dbProvider = input.Provider instanceof DatabaseProviderBase ? input.Provider : undefined;
    const useTransaction = dbProvider != null && dbProvider.ProviderType === ProviderType.Database;

    if (useTransaction && dbProvider) {
        const runTransactionalAttempt = async (): Promise<PersistedArtifactTuple> => {
            await dbProvider.BeginTransaction();
            try {
                const created = await createArtifactTriple(input, false);
                await dbProvider.CommitTransaction();
                return created;
            } catch (error) {
                try {
                    await dbProvider.RollbackTransaction();
                } catch (rollbackError) {
                    LogError(`Failed to rollback ${input.Label} artifact transaction: ${rollbackError}`);
                }
                throw error;
            }
        };
        if (dbProvider.TransactionDepth === 0) {
            return ExecuteWithArtifactSaveRetry(runTransactionalAttempt, {
                OperationLabel: `create ${input.Label} artifact transaction ("${input.FileName}")`,
            });
        }
        return runTransactionalAttempt();
    }

    return createArtifactTriple(input, true);
}

/**
 * Records a non-fatal artifact persistence failure on `detail.Error` so the failure is visible
 * in the database after bounded retries are exhausted while keeping `detail.Status = 'Complete'`.
 * Best-effort: never throws.
 */
export async function RecordArtifactFailureOnDetail(
    detail: MJConversationDetailEntityExtended,
    artifactError: string,
    conversationId: string,
    agentRunId: string | undefined
): Promise<void> {
    try {
        await detail.EnsureSaveComplete();
        detail.Error = `Artifact persistence failed: ${artifactError}`;
        await SaveEntityWithTransientRetry(detail, 'Failed to record artifact error on conversation detail', {
            OperationLabel: `record artifact failure on conversation detail ${detail.ID}`,
        });
    } catch (persistError) {
        const msg = persistError instanceof Error ? persistError.message : String(persistError);
        LogError(
            `Failed to persist artifact failure warning on conversation detail ` +
            `(conversationId=${conversationId}, conversationDetailId=${detail.ID}, ` +
            `agentRunId=${agentRunId ?? 'none'}): ${msg}`,
            undefined,
            persistError
        );
    }
}

