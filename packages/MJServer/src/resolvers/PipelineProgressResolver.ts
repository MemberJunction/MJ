import { GraphQLError } from 'graphql';
import { Resolver, Subscription, Root, ObjectType, Field, Float, Mutation, Arg, Ctx, PubSub, PubSubEngine } from 'type-graphql';
import { AppContext } from '../types.js';
import { LogStatus, LogError } from '@memberjunction/core';
import { GetGlobalObjectStore, IsValidUUID, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import { ResolverBase } from '../generic/ResolverBase.js';

const PIPELINE_PROGRESS_TOPIC = 'PIPELINE_PROGRESS';

/** Global-object-store key holding per-run owner registrations across module instances. */
const PIPELINE_RUN_OWNERS_KEY = '___PipelineProgressRunOwners';

/** Global-object-store key holding the bounded register callback for cross-package callers (e.g. MJDuplicateRunEntityServer). */
const PIPELINE_RUN_OWNERS_REGISTER_KEY = '___PipelineProgressRunOwnersRegister';

/** Global-object-store key holding the clear/tombstone callback for cross-package callers (e.g. MJDuplicateRunEntityServer). */
const PIPELINE_RUN_OWNERS_CLEAR_KEY = '___PipelineProgressRunOwnersClear';

/** Global-object-store key holding the registry metadata (per-user counts, last prune timestamp, config overrides). */
const PIPELINE_RUN_OWNERS_META_KEY = '___PipelineProgressRunOwnersMeta';

/** Fallback idle/tombstone TTL (24h) for pipeline run owner entries before they may be pruned or reused. */
export const DEFAULT_PIPELINE_RUN_OWNER_TTL_MS = 24 * 60 * 60 * 1000; // 24h fallback when PIPELINE_PROGRESS_OWNER_TTL_MS is unset

/** Fallback per-user cap on active + tombstoned pipeline run registrations to bound authenticated DoS growth. */
export const DEFAULT_MAX_PIPELINE_RUN_OWNERS_PER_USER = 500; // 500 concurrent/tombstoned runs per user fallback when PIPELINE_PROGRESS_MAX_RUNS_PER_USER is unset

/** Fallback global cap on total entries in the single-process pipeline run owner registry. */
export const DEFAULT_MAX_PIPELINE_RUN_OWNERS_GLOBAL = 10_000; // 10k total entries fallback when PIPELINE_PROGRESS_MAX_RUNS_GLOBAL is unset

/** Fallback minimum interval (60s) between periodic prune sweeps so inserts stay O(1) amortized. */
export const DEFAULT_PIPELINE_RUN_PRUNE_INTERVAL_MS = 60_000; // 60s sweep cadence fallback when PIPELINE_PROGRESS_PRUNE_INTERVAL_MS is unset

/** Configuration overrides for the single-process pipeline run owner registry bounds. */
export interface PipelineRunOwnerRegistryConfig {
    TtlMs: number;
    MaxPerUser: number;
    MaxGlobal: number;
    PruneIntervalMs: number;
}

/** Options controlling capacity/tombstone enforcement when registering a pipeline run owner. */
export interface RegisterPipelineRunOwnerOptions {
    /**
     * When true, the run ID was generated server-side (e.g. `VectorizeEntity`, `RunAutotagPipeline`).
     * Completed tombstones may be evicted oldest-first at capacity so historical runs never block
     * legitimate server-initiated pipelines, while client-supplied IDs stay strictly capped.
     */
    ServerGenerated?: boolean;
}

interface PipelineRunOwnerRecord {
    OwnerUserID: string;
    UpdatedAtMs: number;
    Tombstoned?: boolean;
}

interface PipelineRunOwnersMeta {
    LastPruneAtMs: number;
    UserCounts: UUIDMap<number>;
    ConfigOverrides: Partial<PipelineRunOwnerRegistryConfig>;
}

function parsePositiveIntEnv(name: string, fallback: number): number {
    const raw = process.env[name];
    if (!raw) return fallback;
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function getEffectiveConfig(meta: PipelineRunOwnersMeta): PipelineRunOwnerRegistryConfig {
    return {
        TtlMs: meta.ConfigOverrides.TtlMs ?? parsePositiveIntEnv('PIPELINE_PROGRESS_OWNER_TTL_MS', DEFAULT_PIPELINE_RUN_OWNER_TTL_MS),
        MaxPerUser: meta.ConfigOverrides.MaxPerUser ?? parsePositiveIntEnv('PIPELINE_PROGRESS_MAX_RUNS_PER_USER', DEFAULT_MAX_PIPELINE_RUN_OWNERS_PER_USER),
        MaxGlobal: meta.ConfigOverrides.MaxGlobal ?? parsePositiveIntEnv('PIPELINE_PROGRESS_MAX_RUNS_GLOBAL', DEFAULT_MAX_PIPELINE_RUN_OWNERS_GLOBAL),
        PruneIntervalMs: meta.ConfigOverrides.PruneIntervalMs ?? parsePositiveIntEnv('PIPELINE_PROGRESS_PRUNE_INTERVAL_MS', DEFAULT_PIPELINE_RUN_PRUNE_INTERVAL_MS),
    };
}

function getPipelineRunOwnersMap(): Map<string, PipelineRunOwnerRecord> {
    const store = GetGlobalObjectStore();
    if (!store[PIPELINE_RUN_OWNERS_KEY]) {
        store[PIPELINE_RUN_OWNERS_KEY] = new Map<string, PipelineRunOwnerRecord>();
    }
    return store[PIPELINE_RUN_OWNERS_KEY] as Map<string, PipelineRunOwnerRecord>;
}

function getPipelineRunOwnersMeta(): PipelineRunOwnersMeta {
    const store = GetGlobalObjectStore();
    if (!store[PIPELINE_RUN_OWNERS_META_KEY]) {
        store[PIPELINE_RUN_OWNERS_META_KEY] = {
            LastPruneAtMs: 0,
            UserCounts: new UUIDMap<number>(),
            ConfigOverrides: {},
        };
    }
    return store[PIPELINE_RUN_OWNERS_META_KEY] as PipelineRunOwnersMeta;
}

function normalizeRunKey(pipelineRunID: string): string {
    return pipelineRunID.trim().toLowerCase();
}

function decrementUserCount(meta: PipelineRunOwnersMeta, ownerUserID: string): void {
    const current = meta.UserCounts.Get(ownerUserID) ?? 0;
    if (current <= 1) {
        meta.UserCounts.Delete(ownerUserID);
    } else {
        meta.UserCounts.Set(ownerUserID, current - 1);
    }
}

function rebuildUserCounts(owners: Map<string, PipelineRunOwnerRecord>, meta: PipelineRunOwnersMeta): void {
    meta.UserCounts.Clear();
    for (const entry of owners.values()) {
        meta.UserCounts.Set(entry.OwnerUserID, (meta.UserCounts.Get(entry.OwnerUserID) ?? 0) + 1);
    }
}

function pruneExpiredRunOwners(
    owners: Map<string, PipelineRunOwnerRecord>,
    meta: PipelineRunOwnersMeta,
    nowMs: number,
    ttlMs: number
): void {
    for (const [key, entry] of owners.entries()) {
        if (nowMs - entry.UpdatedAtMs > ttlMs) {
            owners.delete(key);
        }
    }
    rebuildUserCounts(owners, meta);
    meta.LastPruneAtMs = nowMs;
}

function evictOldestTombstones(
    owners: Map<string, PipelineRunOwnerRecord>,
    meta: PipelineRunOwnersMeta,
    countNeeded: number,
    ownerUserID?: string
): number {
    if (countNeeded <= 0) {
        return 0;
    }
    const candidates: Array<{ key: string; updatedAtMs: number; ownerUserID: string }> = [];
    for (const [key, entry] of owners.entries()) {
        if (!entry.Tombstoned) {
            continue;
        }
        if (ownerUserID && !UUIDsEqual(entry.OwnerUserID, ownerUserID)) {
            continue;
        }
        candidates.push({ key, updatedAtMs: entry.UpdatedAtMs, ownerUserID: entry.OwnerUserID });
    }
    candidates.sort((a, b) => a.updatedAtMs - b.updatedAtMs);
    let evicted = 0;
    for (const candidate of candidates) {
        if (evicted >= countNeeded) {
            break;
        }
        if (owners.delete(candidate.key)) {
            decrementUserCount(meta, candidate.ownerUserID);
            evicted++;
        }
    }
    return evicted;
}

/**
 * Configures runtime bounds for the single-process pipeline run owner registry.
 */
export function ConfigurePipelineRunOwnerRegistry(overrides: Partial<PipelineRunOwnerRegistryConfig>): void {
    const meta = getPipelineRunOwnersMeta();
    meta.ConfigOverrides = { ...overrides };
}

/**
 * Records the owning user ID for a pipeline run so subsequent `PublishPipelineProgress`
 * mutations and `PipelineProgress` subscriptions can enforce per-run ownership.
 *
 * **Single-process limitation**: Ownership entries live in this Node process's global object
 * store. In multi-replica MJAPI deployments without a shared backing store (e.g. Redis), a run
 * registered on replica A is not visible on replica B; route sticky traffic or back this registry
 * with shared state for multi-instance enforcement.
 */
export function RegisterPipelineRunOwner(
    pipelineRunID: string,
    ownerUserID: string,
    options?: RegisterPipelineRunOwnerOptions
): void {
    const trimmedRunID = typeof pipelineRunID === 'string' ? pipelineRunID.trim() : '';
    const trimmedOwner = typeof ownerUserID === 'string' ? ownerUserID.trim() : '';
    if (!trimmedRunID || !IsValidUUID(trimmedRunID)) {
        throw new GraphQLError('pipelineRunID must be a valid UUID', {
            extensions: { code: 'BAD_USER_INPUT' },
        });
    }
    if (!trimmedOwner) {
        return;
    }

    const key = normalizeRunKey(trimmedRunID);
    const owners = getPipelineRunOwnersMap();
    const meta = getPipelineRunOwnersMeta();
    const cfg = getEffectiveConfig(meta);
    const nowMs = Date.now();

    // Periodic pruning only — avoids an O(N) scan on every single insert.
    if (nowMs - meta.LastPruneAtMs >= cfg.PruneIntervalMs) {
        pruneExpiredRunOwners(owners, meta, nowMs, cfg.TtlMs);
    }

    const existing = owners.get(key);
    if (existing) {
        if (nowMs - existing.UpdatedAtMs > cfg.TtlMs) {
            owners.delete(key);
            decrementUserCount(meta, existing.OwnerUserID);
        } else {
            if (!UUIDsEqual(existing.OwnerUserID, trimmedOwner)) {
                throw new GraphQLError(`Pipeline run ${trimmedRunID} is already registered to another owner`, {
                    extensions: { code: 'FORBIDDEN' },
                });
            }
            if (existing.Tombstoned) {
                throw new GraphQLError(`Pipeline run ${trimmedRunID} has already completed and is reserved until TTL expiry`, {
                    extensions: { code: 'FORBIDDEN' },
                });
            }
            existing.UpdatedAtMs = nowMs;
            return;
        }
    }

    const allowTombstoneEviction = options?.ServerGenerated === true;

    // Enforce global and per-user caps (pruning expired entries first; for server-generated run IDs,
    // evict oldest tombstones before refusing so completed runs never starve legitimate pipelines).
    if (owners.size >= cfg.MaxGlobal) {
        pruneExpiredRunOwners(owners, meta, nowMs, cfg.TtlMs);
        if (owners.size >= cfg.MaxGlobal && allowTombstoneEviction) {
            evictOldestTombstones(owners, meta, owners.size - cfg.MaxGlobal + 1);
        }
        if (owners.size >= cfg.MaxGlobal) {
            throw new GraphQLError('Pipeline progress owner registry is at capacity; retry later', {
                extensions: { code: 'TOO_MANY_REQUESTS' },
            });
        }
    }

    const currentUserCount = meta.UserCounts.Get(trimmedOwner) ?? 0;
    if (currentUserCount >= cfg.MaxPerUser) {
        pruneExpiredRunOwners(owners, meta, nowMs, cfg.TtlMs);
        let refreshedCount = meta.UserCounts.Get(trimmedOwner) ?? 0;
        if (refreshedCount >= cfg.MaxPerUser && allowTombstoneEviction) {
            evictOldestTombstones(owners, meta, refreshedCount - cfg.MaxPerUser + 1, trimmedOwner);
            refreshedCount = meta.UserCounts.Get(trimmedOwner) ?? 0;
        }
        if (refreshedCount >= cfg.MaxPerUser) {
            throw new GraphQLError('Caller has reached the maximum number of active or tombstoned pipeline run registrations', {
                extensions: { code: 'TOO_MANY_REQUESTS' },
            });
        }
    }

    owners.set(key, { OwnerUserID: trimmedOwner, UpdatedAtMs: nowMs });
    meta.UserCounts.Set(trimmedOwner, (meta.UserCounts.Get(trimmedOwner) ?? 0) + 1);
}

// Expose the bounded registrar and clear callback via global store so MJCoreEntitiesServer
// (e.g. MJDuplicateRunEntityServer) can register and tombstone owners without adding a circular
// dependency on @memberjunction/server.
GetGlobalObjectStore()[PIPELINE_RUN_OWNERS_REGISTER_KEY] = RegisterPipelineRunOwner;
GetGlobalObjectStore()[PIPELINE_RUN_OWNERS_CLEAR_KEY] = ClearPipelineRunOwner;

/**
 * Returns the registered owning user ID for a pipeline run (including tombstoned entries
 * still within TTL), or `undefined` if unknown or expired.
 */
export function GetPipelineRunOwner(pipelineRunID: string): string | undefined {
    const key = normalizeRunKey(pipelineRunID);
    if (!key) {
        return undefined;
    }
    const owners = getPipelineRunOwnersMap();
    const entry = owners.get(key);
    if (!entry) {
        return undefined;
    }
    const meta = getPipelineRunOwnersMeta();
    const cfg = getEffectiveConfig(meta);
    if (Date.now() - entry.UpdatedAtMs > cfg.TtlMs) {
        owners.delete(key);
        decrementUserCount(meta, entry.OwnerUserID);
        return undefined;
    }
    return entry.OwnerUserID;
}

/**
 * Marks the owner entry for a completed/errored pipeline run as a tombstone until TTL expires
 * so another user cannot immediately hijack the run ID after completion.
 */
export function ClearPipelineRunOwner(pipelineRunID: string): void {
    const key = normalizeRunKey(pipelineRunID);
    if (!key) {
        return;
    }
    const owners = getPipelineRunOwnersMap();
    const entry = owners.get(key);
    if (!entry) {
        return;
    }
    entry.Tombstoned = true;
    entry.UpdatedAtMs = Date.now();
}

/**
 * Clears all registered pipeline run owners and resets registry metadata. Intended for unit tests.
 */
export function ResetPipelineRunOwnersForTest(): void {
    getPipelineRunOwnersMap().clear();
    const meta = getPipelineRunOwnersMeta();
    meta.LastPruneAtMs = 0;
    meta.UserCounts.Clear();
    meta.ConfigOverrides = {};
}

/**
 * Stage of the knowledge pipeline.
 */
export type PipelineStageType = 'extract' | 'autotag' | 'vectorize' | 'complete' | 'error';

@ObjectType()
export class PipelineProgressNotification {
    @Field()
    PipelineRunID: string;

    @Field()
    Stage: string;

    @Field()
    TotalItems: number;

    @Field()
    ProcessedItems: number;

    @Field({ nullable: true })
    CurrentItem?: string;

    @Field(() => Float)
    ElapsedMs: number;

    @Field(() => Float, { nullable: true })
    EstimatedRemainingMs?: number;

    @Field(() => Float)
    PercentComplete: number;
}

/**
 * Internal PubSub wire payload carrying server-side ownership metadata.
 * `OwnerUserID` is intentionally NOT exposed as a GraphQL `@Field()`.
 */
export interface PipelineProgressTopicPayload extends PipelineProgressNotification {
    OwnerUserID?: string;
}

@ObjectType()
export class PipelineStartResult {
    @Field()
    Success: boolean;

    @Field()
    PipelineRunID: string;

    @Field({ nullable: true })
    ErrorMessage?: string;
}

/**
 * Fail-closed subscription filter for `PipelineProgress`.
 * Delivers an event only when `PipelineRunID` matches AND either:
 *   - the subscriber is a system user (`context.userPayload.isSystemUser === true`), OR
 *   - `payload.OwnerUserID` is present and matches `context.userPayload.userRecord.ID`.
 */
export function PipelineProgressFilter({
    payload,
    args,
    context,
}: {
    payload: PipelineProgressTopicPayload;
    args: { pipelineRunID: string };
    context?: AppContext;
}): boolean {
    if (!payload?.PipelineRunID || !args?.pipelineRunID) {
        return false;
    }
    const runMatches =
        UUIDsEqual(payload.PipelineRunID, args.pipelineRunID) ||
        payload.PipelineRunID === args.pipelineRunID;
    if (!runMatches) {
        return false;
    }
    if (context?.userPayload?.isSystemUser === true) {
        return true;
    }
    const callerUserID = context?.userPayload?.userRecord?.ID;
    const ownerUserID = payload.OwnerUserID;
    if (!callerUserID || !ownerUserID) {
        return false;
    }
    return UUIDsEqual(ownerUserID, callerUserID);
}

@Resolver()
export class PipelineProgressResolver extends ResolverBase {
    /**
     * Subscribe to pipeline progress notifications for a specific pipeline run.
     */
    @Subscription(() => PipelineProgressNotification, {
        topics: PIPELINE_PROGRESS_TOPIC,
        filter: PipelineProgressFilter,
    })
    PipelineProgress(
        @Root() notification: PipelineProgressTopicPayload,
        @Arg('pipelineRunID') _pipelineRunID: string
    ): PipelineProgressNotification {
        // Explicitly project public fields so internal OwnerUserID is never leaked to subscribers.
        return {
            PipelineRunID: notification.PipelineRunID,
            Stage: notification.Stage,
            TotalItems: notification.TotalItems,
            ProcessedItems: notification.ProcessedItems,
            CurrentItem: notification.CurrentItem,
            ElapsedMs: notification.ElapsedMs,
            EstimatedRemainingMs: notification.EstimatedRemainingMs,
            PercentComplete: notification.PercentComplete,
        };
    }

    /**
     * Publish a pipeline progress update. Requires an authenticated caller who either
     * owns the target `pipelineRunID` or holds system-user privileges.
     *
     * **Single-process limitation**: Ownership checks consult this process's global object store.
     */
    @Mutation(() => Boolean)
    async PublishPipelineProgress(
        @Arg('pipelineRunID') pipelineRunID: string,
        @Arg('stage') stage: string,
        @Arg('totalItems') totalItems: number,
        @Arg('processedItems') processedItems: number,
        @Arg('currentItem', { nullable: true }) currentItem: string | undefined,
        @Arg('elapsedMs', () => Float) elapsedMs: number,
        @Arg('estimatedRemainingMs', () => Float, { nullable: true }) estimatedRemainingMs: number | undefined,
        @PubSub() pubSub: PubSubEngine,
        @Ctx() { userPayload }: AppContext = {} as AppContext
    ): Promise<boolean> {
        const isSystemUser = userPayload?.isSystemUser === true;
        const callerUserID = userPayload?.userRecord?.ID;
        if (!isSystemUser && !callerUserID) {
            throw new GraphQLError('Authentication required to publish pipeline progress', {
                extensions: { code: 'UNAUTHENTICATED' },
            });
        }
        if (!pipelineRunID || !IsValidUUID(pipelineRunID.trim())) {
            throw new GraphQLError('pipelineRunID must be a valid UUID', {
                extensions: { code: 'BAD_USER_INPUT' },
            });
        }

        const registeredOwner = GetPipelineRunOwner(pipelineRunID);
        if (!isSystemUser && registeredOwner && !UUIDsEqual(registeredOwner, callerUserID)) {
            throw new GraphQLError(`Forbidden: caller does not own pipeline run ${pipelineRunID}`, {
                extensions: { code: 'FORBIDDEN' },
            });
        }

        const ownerUserID = registeredOwner ?? callerUserID;
        if (!registeredOwner && ownerUserID) {
            RegisterPipelineRunOwner(pipelineRunID, ownerUserID);
        }

        try {
            const percentComplete = totalItems > 0 ? Math.round((processedItems / totalItems) * 100) : 0;

            const notification: PipelineProgressTopicPayload = {
                PipelineRunID: pipelineRunID,
                Stage: stage,
                TotalItems: totalItems,
                ProcessedItems: processedItems,
                CurrentItem: currentItem,
                ElapsedMs: elapsedMs,
                EstimatedRemainingMs: estimatedRemainingMs,
                PercentComplete: percentComplete,
                ...(ownerUserID ? { OwnerUserID: ownerUserID } : {}),
            };

            await pubSub.publish(PIPELINE_PROGRESS_TOPIC, notification);
            LogStatus(`PipelineProgress: ${stage} ${processedItems}/${totalItems} (${percentComplete}%)`);
            return true;
        } catch (error) {
            LogError(`PipelineProgressResolver.PublishPipelineProgress failed: ${error}`);
            return false;
        }
    }
}
