import {
    IMetadataProvider,
    LogError,
    Metadata,
    RunView,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import { MJFileEntity, MJNotetakerRecordingShardEntity, MJNotetakerSessionEntity } from '@memberjunction/core-entities';
import { FileStorageEngine } from '@memberjunction/storage';
import { EscapeSQLString, UUIDMap } from '@memberjunction/global';
import {
    BuildLeaseReleaseSaveOptions, ClaimNotetakerPurgeLease, ClearNotetakerLease,
    IsNotetakerPurgeActive, ReadNotetakerLease,
} from './notetaker-lease';
import { NOTETAKER_SESSION_ENTITY, NOTETAKER_SHARD_ENTITY } from './notetaker-types';

/** Default bounded batch size per retention sweep pass. */
export const DEFAULT_NOTETAKER_RETENTION_BATCH_SIZE = 200;
/** Default retry window (24 hours) before failed-session recording shards are purged by the retention janitor. */
const DEFAULT_FAILED_SHARD_RETRY_HOURS = 24;
/** Maximum age (24 hours) for abandoned `Recording`/`Paused` sessions with no updates before shards are swept. */
const DEFAULT_ABANDONED_SESSION_MAX_HOURS = 24;
/** Maximum age (2 hours) for a stuck `Transcribing` session (crash/OOM) before janitor marks it `Failed` (`ADV-17`). */
const DEFAULT_STALE_TRANSCRIBING_HOURS = 2;
/** Milliseconds per hour for retention window arithmetic. */
const MS_PER_HOUR = 60 * 60 * 1000;
/** Bounded batch size per loop iteration when deleting recording shards for one session. */
const SHARD_DELETE_BATCH_SIZE = 1_000;
/** Safety upper bound on batch iterations per session to prevent infinite loops on runaway data. */
const MAX_SHARD_PURGE_BATCHES = 20;

/** Computes the failure-path shard retry expiration timestamp (`failedAt + retryHours`, default 24h). */
export function ComputeNotetakerFailedShardRetentionUntil(
    failedAt: Date = new Date(),
    retryHours: number = DEFAULT_FAILED_SHARD_RETRY_HOURS
): Date {
    const safeHours = Number.isFinite(retryHours) && retryHours > 0 ? retryHours : DEFAULT_FAILED_SHARD_RETRY_HOURS;
    return new Date(failedAt.getTime() + safeHours * MS_PER_HOUR);
}

/**
 * Deletes ALL ephemeral `MJ: Notetaker Recording Shards` rows for a session in bounded batches
 * and stamps `ShardsPurgedAt` ONLY after verifying zero shards remain and every delete succeeded.
 * Throws if any delete fails, if rows remain after the batch ceiling, or if stamping `ShardsPurgedAt` fails.
 */
export async function PurgeSessionRecordingShards(
    provider: IMetadataProvider,
    session: MJNotetakerSessionEntity,
    contextUser: UserInfo,
    purgedAt: Date = new Date()
): Promise<{ SessionID: string; PurgedShardCount: number; PurgedAt: Date }> {
    if (session.Status === 'Transcribing') {
        throw new Error(`Refusing to purge recording shards for session '${session.ID}' while status is 'Transcribing'.`);
    }
    const rv = RunView.FromMetadataProvider(provider);
    let purgedCount = 0;

    for (let batch = 0; batch < MAX_SHARD_PURGE_BATCHES; batch++) {
        const shardsRes = await rv.RunView<MJNotetakerRecordingShardEntity>(
            {
                EntityName: NOTETAKER_SHARD_ENTITY,
                ExtraFilter: `NotetakerSessionID = '${EscapeSQLString(session.ID)}'`,
                MaxRows: SHARD_DELETE_BATCH_SIZE,
                ResultType: 'entity_object',
            },
            contextUser
        );
        if (!shardsRes.Success) {
            throw new Error(`Could not load shards to purge for session '${session.ID}': ${shardsRes.ErrorMessage}`);
        }
        const rows = shardsRes.Results ?? [];
        if (rows.length === 0) {
            break;
        }
        for (const shard of rows) {
            const deleted = await shard.Delete();
            if (!deleted) {
                throw new Error(
                    `Failed to delete recording shard '${shard.ID}' for session '${session.ID}': ${
                        shard.LatestResult?.CompleteMessage || shard.LatestResult?.Message || 'Delete returned false'
                    }`
                );
            }
            purgedCount += 1;
        }
        if (rows.length < SHARD_DELETE_BATCH_SIZE) {
            break;
        }
        if (batch === MAX_SHARD_PURGE_BATCHES - 1) {
            throw new Error(
                `Exceeded maximum shard purge batches (${MAX_SHARD_PURGE_BATCHES}) for session '${session.ID}'; ShardsPurgedAt not stamped.`
            );
        }
    }

    const saveOpts = BuildLeaseReleaseSaveOptions(session.Status, session.ConfigurationJSON ?? null);
    if (ReadNotetakerLease(session.ConfigurationJSON)?.phase === 'Purging') {
        session.ConfigurationJSON = ClearNotetakerLease(session.ConfigurationJSON);
    }
    session.ShardsPurgedAt = purgedAt;
    if (await session.Save(saveOpts)) {
        return { SessionID: session.ID, PurgedShardCount: purgedCount, PurgedAt: purgedAt };
    }

    // Retry once against a freshly loaded session so concurrent lease claims or Enhancing -> Completed transitions are preserved.
    const fresh = await provider.GetEntityObject<MJNotetakerSessionEntity>(NOTETAKER_SESSION_ENTITY, contextUser);
    if (fresh && typeof fresh.Load === 'function' && (await fresh.Load(session.ID))) {
        if (fresh.ShardsPurgedAt != null) {
            return { SessionID: session.ID, PurgedShardCount: purgedCount, PurgedAt: fresh.ShardsPurgedAt };
        }
        if (fresh.Status === 'Enhancing' || fresh.Status === 'Completed' || fresh.Status === 'Cancelled') {
            const retryOpts = BuildLeaseReleaseSaveOptions(fresh.Status, fresh.ConfigurationJSON ?? null);
            fresh.ShardsPurgedAt = purgedAt;
            if (await fresh.Save(retryOpts)) {
                return { SessionID: session.ID, PurgedShardCount: purgedCount, PurgedAt: purgedAt };
            }
        }
    }

    throw new Error(
        `Deleted ${purgedCount} shard(s) for session '${session.ID}' but failed to stamp ShardsPurgedAt: ${
            session.LatestResult?.CompleteMessage || session.LatestResult?.Message || 'Save returned false'
        }`
    );
}

/** Summary returned by {@link RunNotetakerAudioRetentionSweep}. */
export interface NotetakerAudioRetentionSweepResult {
    SessionsShardsPurged: number;
    TotalShardsDeleted: number;
    RetainedAudioFilesDeleted: number;
    Failures: string[];
}

/** Injectable options for {@link RunNotetakerAudioRetentionSweep}. */
export interface NotetakerAudioRetentionSweepOptions {
    Provider?: IMetadataProvider;
    MaxSessionsPerRun?: number;
    AbandonedSessionMaxHours?: number;
    Now?: Date;
    /** Optional storage blob deleter override for deterministic testing. */
    DeleteStorageBlob?: (file: MJFileEntity, contextUser: UserInfo) => Promise<void>;
}

/**
 * Bounded retention janitor enforcing Master Plan §8 audio retention guarantees:
 * 1. Purges ephemeral `MJ: Notetaker Recording Shards` rows for:
 *    - `Failed` sessions whose `FailedShardRetentionUntil <= now` (never `Transcribing` sessions!)
 *    - `Completed` or `Cancelled` sessions with `ShardsPurgedAt IS NULL`
 *    - Abandoned `Recording` or `Paused` sessions idle past `AbandonedSessionMaxHours` (default 24h)
 * 2. Deletes expired retained audio files (`AudioFileID IS NOT NULL AND AudioDeleteAfterAt <= now`)
 *    from MJ Storage and `MJ: Files`, failing without deleting the DB row if the storage blob cannot be removed.
 */
export async function RunNotetakerAudioRetentionSweep(
    contextUser: UserInfo,
    options: NotetakerAudioRetentionSweepOptions = {}
): Promise<NotetakerAudioRetentionSweepResult> {
    const provider = options.Provider ?? Metadata.Provider;
    const systemUser = (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? contextUser;
    const now = options.Now ?? new Date();
    const nowIso = now.toISOString();
    const abandonedHours = Math.max(1, Math.floor(options.AbandonedSessionMaxHours ?? DEFAULT_ABANDONED_SESSION_MAX_HOURS));
    const abandonedCutoffDate = new Date(now.getTime() - abandonedHours * MS_PER_HOUR);
    const abandonedCutoffIso = abandonedCutoffDate.toISOString();
    const staleTranscribingCutoffIso = new Date(now.getTime() - DEFAULT_STALE_TRANSCRIBING_HOURS * MS_PER_HOUR).toISOString();
    const maxSessions = Math.max(1, Math.min(2000, Math.floor(options.MaxSessionsPerRun ?? DEFAULT_NOTETAKER_RETENTION_BATCH_SIZE)));

    const result: NotetakerAudioRetentionSweepResult = {
        SessionsShardsPurged: 0,
        TotalShardsDeleted: 0,
        RetainedAudioFilesDeleted: 0,
        Failures: [],
    };

    const rv = RunView.FromMetadataProvider(provider);

    // 1a. Recover crashed/orphaned Transcribing sessions older than 2h by transitioning to Failed + 24h shard TTL (ADV-17)
    const staleTranscribingRes = await rv.RunView<MJNotetakerSessionEntity>(
        {
            EntityName: NOTETAKER_SESSION_ENTITY,
            ExtraFilter: `Status = 'Transcribing' AND __mj_UpdatedAt <= '${EscapeSQLString(staleTranscribingCutoffIso)}'`,
            OrderBy: '__mj_UpdatedAt ASC',
            MaxRows: maxSessions,
            ResultType: 'entity_object',
        },
        systemUser
    );
    if (!staleTranscribingRes.Success) {
        result.Failures.push(`Query stale-transcribing sessions failed: ${staleTranscribingRes.ErrorMessage}`);
    } else {
        for (const stale of staleTranscribingRes.Results ?? []) {
            try {
                // ADV-22: Conditional save on Status='Transcribing' + observed ConfigurationJSON so a worker that just committed Enhancing is never overwritten
                const staleOpts = BuildLeaseReleaseSaveOptions('Transcribing', stale.ConfigurationJSON ?? null);
                stale.Status = 'Failed';
                stale.ErrorMessage = 'Transcription worker timed out before completion.';
                stale.ConfigurationJSON = ClearNotetakerLease(stale.ConfigurationJSON);
                stale.FailedShardRetentionUntil = ComputeNotetakerFailedShardRetentionUntil(now);
                if (!(await stale.Save(staleOpts))) {
                    throw new Error(stale.LatestResult?.CompleteMessage || stale.LatestResult?.Message || 'Save returned false');
                }
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                LogError(`NotetakerAudioRetentionSweep stale-transcribing recovery failed for session ${stale.ID}: ${msg}`);
                result.Failures.push(`StaleTranscribing ${stale.ID}: ${msg}`);
            }
        }
    }

    // 1b. Purge shards for expired Failed sessions, Enhancing/Completed/Cancelled sessions (ADV-16), and abandoned Recording/Paused (ADV-18)
    const shardSessionsRes = await rv.RunView<MJNotetakerSessionEntity>(
        {
            EntityName: NOTETAKER_SESSION_ENTITY,
            ExtraFilter:
                `ShardsPurgedAt IS NULL AND (` +
                `(Status = 'Failed' AND FailedShardRetentionUntil IS NOT NULL AND FailedShardRetentionUntil <= '${EscapeSQLString(nowIso)}') ` +
                `OR Status IN ('Enhancing', 'Completed', 'Cancelled') ` +
                `OR (Status IN ('Recording', 'Paused') AND __mj_UpdatedAt <= '${EscapeSQLString(abandonedCutoffIso)}'))`,
            OrderBy: '__mj_UpdatedAt ASC',
            MaxRows: maxSessions,
            ResultType: 'entity_object',
        },
        systemUser
    );
    if (!shardSessionsRes.Success) {
        result.Failures.push(`Query shard-purge sessions failed: ${shardSessionsRes.ErrorMessage}`);
    } else {
        for (const session of shardSessionsRes.Results ?? []) {
            try {
                if (session.Status === 'Recording' || session.Status === 'Paused') {
                    const latestShardRes = await rv.RunView<Pick<MJNotetakerRecordingShardEntity, 'RecordedAt'>>(
                        {
                            EntityName: NOTETAKER_SHARD_ENTITY,
                            ExtraFilter: `NotetakerSessionID = '${EscapeSQLString(session.ID)}'`,
                            Fields: ['RecordedAt'],
                            OrderBy: 'RecordedAt DESC',
                            MaxRows: 1,
                            ResultType: 'simple',
                        },
                        systemUser
                    );
                    if (!latestShardRes.Success) {
                        throw new Error(`Could not read the newest recording shard: ${latestShardRes.ErrorMessage}`);
                    }
                    const latestRecordedAt = latestShardRes.Results?.[0]?.RecordedAt
                        ? new Date(latestShardRes.Results[0].RecordedAt)
                        : null;
                    if (latestRecordedAt && latestRecordedAt.getTime() > abandonedCutoffDate.getTime()) {
                        continue; // Still actively receiving shards
                    }
                    const observedStatus = session.Status;
                    const observedConfigJson = session.ConfigurationJSON ?? null;
                    const cancelOpts = BuildLeaseReleaseSaveOptions(observedStatus, observedConfigJson);
                    session.Status = 'Cancelled';
                    session.ErrorMessage = 'Abandoned capture session timed out before finalization.';
                    session.ConfigurationJSON = ClearNotetakerLease(observedConfigJson);
                    if (!(await session.Save(cancelOpts))) {
                        throw new Error(
                            `Concurrent status transition prevented cancelling abandoned session '${session.ID}': ${
                                session.LatestResult?.CompleteMessage || session.LatestResult?.Message || 'Save returned false'
                            }`
                        );
                    }
                } else if (session.Status === 'Failed') {
                    if (IsNotetakerPurgeActive(session.ConfigurationJSON, now)) {
                        continue; // Another sweep is purging this session
                    }
                    if (!(await ClaimNotetakerPurgeLease(session, now))) {
                        throw new Error(
                            `Could not lock expired failed session '${session.ID}' before shard purge: ${
                                session.LatestResult?.CompleteMessage || session.LatestResult?.Message || 'Save returned false'
                            }`
                        );
                    }
                }
                const purged = await PurgeSessionRecordingShards(provider, session, systemUser, now);
                result.SessionsShardsPurged += 1;
                result.TotalShardsDeleted += purged.PurgedShardCount;
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                LogError(`NotetakerAudioRetentionSweep shard purge failed for session ${session.ID}: ${msg}`);
                result.Failures.push(`ShardPurge ${session.ID}: ${msg}`);
            }
        }
    }

    // 2. Delete expired temporarily-retained audio files (AudioDeleteAfterAt <= now)
    const audioSessionsRes = await rv.RunView<MJNotetakerSessionEntity>(
        {
            EntityName: NOTETAKER_SESSION_ENTITY,
            ExtraFilter:
                `AudioFileID IS NOT NULL ` +
                `AND AudioRetentionPolicy = 'Retain Temporarily' ` +
                `AND AudioDeleteAfterAt IS NOT NULL ` +
                `AND AudioDeleteAfterAt <= '${EscapeSQLString(nowIso)}'`,
            OrderBy: 'AudioDeleteAfterAt ASC',
            MaxRows: maxSessions,
            ResultType: 'entity_object',
        },
        systemUser
    );
    if (!audioSessionsRes.Success) {
        result.Failures.push(`Query expired-audio sessions failed: ${audioSessionsRes.ErrorMessage}`);
    } else {
        const audioSessions = audioSessionsRes.Results ?? [];
        const storageEngine = FileStorageEngine.Instance;
        const accountsByProvider = new UUIDMap<(typeof storageEngine.AccountsWithProviders)[number]>();
        if (!options.DeleteStorageBlob && audioSessions.length > 0) {
            await storageEngine.Config(false, systemUser);
            for (const entry of storageEngine.AccountsWithProviders) {
                accountsByProvider.Set(entry.provider.ID, entry);
            }
        }
        for (const session of audioSessions) {
            const audioFileId = session.AudioFileID;
            if (!audioFileId) continue;
            try {
                const file = await provider.GetEntityObject<MJFileEntity>('MJ: Files', systemUser);
                const loaded = await file.Load(audioFileId);
                if (loaded) {
                    if (options.DeleteStorageBlob) {
                        await options.DeleteStorageBlob(file, systemUser);
                    } else if (file.ProviderKey) {
                        const match = accountsByProvider.Get(file.ProviderID);
                        if (!match) {
                            throw new Error(
                                `No storage account found for FileStorageProvider '${file.ProviderID}'; refusing to delete MJ: Files row without removing blob.`
                            );
                        }
                        const driver = await storageEngine.GetDriver(match.account.ID, systemUser);
                        const deletedBlob = await driver.DeleteObject(file.ProviderKey);
                        if (!deletedBlob) {
                            throw new Error(`Storage driver returned false deleting blob '${file.ProviderKey}'.`);
                        }
                    }
                    // Clear FK on session BEFORE deleting MJ: Files row so FK constraint never blocks delete
                    session.AudioFileID = null;
                    if (!(await session.Save())) {
                        throw new Error(`Could not clear AudioFileID on session ${session.ID}`);
                    }
                    if (!(await file.Delete())) {
                        throw new Error(`Could not delete MJ: Files row '${file.ID}'`);
                    }
                    result.RetainedAudioFilesDeleted += 1;
                } else {
                    session.AudioFileID = null;
                    if (!(await session.Save())) {
                        throw new Error(`Could not clear dangling AudioFileID on session ${session.ID}`);
                    }
                }
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                LogError(`NotetakerAudioRetentionSweep audio delete failed for session ${session.ID}: ${msg}`);
                result.Failures.push(`AudioDelete ${session.ID}: ${msg}`);
            }
        }
    }

    return result;
}
