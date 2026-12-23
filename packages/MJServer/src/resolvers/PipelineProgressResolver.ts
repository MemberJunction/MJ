import { Resolver, Subscription, Root, ObjectType, Field, Float, Mutation, Arg, Ctx, PubSub, PubSubEngine } from 'type-graphql';
import { AppContext } from '../types.js';
import { LogStatus, LogError } from '@memberjunction/core';
import { GetGlobalObjectStore, UUIDsEqual } from '@memberjunction/global';
import { ResolverBase } from '../generic/ResolverBase.js';

const PIPELINE_PROGRESS_TOPIC = 'PIPELINE_PROGRESS';

/** Global-object-store key holding per-run owner registrations across module instances. */
const PIPELINE_RUN_OWNERS_KEY = '___PipelineProgressRunOwners';

/** Fallback idle TTL (24h) for abandoned pipeline run owner entries that never emitted a terminal stage. */
const DEFAULT_PIPELINE_RUN_OWNER_TTL_MS = 24 * 60 * 60 * 1000;

interface PipelineRunOwnerRecord {
    OwnerUserID: string;
    UpdatedAtMs: number;
}

function getPipelineRunOwnersMap(): Map<string, PipelineRunOwnerRecord> {
    const store = GetGlobalObjectStore();
    if (!store[PIPELINE_RUN_OWNERS_KEY]) {
        store[PIPELINE_RUN_OWNERS_KEY] = new Map<string, PipelineRunOwnerRecord>();
    }
    return store[PIPELINE_RUN_OWNERS_KEY] as Map<string, PipelineRunOwnerRecord>;
}

function normalizeRunKey(pipelineRunID: string): string {
    return pipelineRunID.trim().toLowerCase();
}

function pruneExpiredRunOwners(owners: Map<string, PipelineRunOwnerRecord>, nowMs: number): void {
    for (const [key, entry] of owners.entries()) {
        if (nowMs - entry.UpdatedAtMs > DEFAULT_PIPELINE_RUN_OWNER_TTL_MS) {
            owners.delete(key);
        }
    }
}

/**
 * Records the owning user ID for a pipeline run so subsequent `PublishPipelineProgress`
 * mutations and `PipelineProgress` subscriptions can enforce per-run ownership.
 */
export function RegisterPipelineRunOwner(pipelineRunID: string, ownerUserID: string): void {
    const key = normalizeRunKey(pipelineRunID);
    const trimmedOwner = ownerUserID.trim();
    if (!key || !trimmedOwner) {
        return;
    }
    const owners = getPipelineRunOwnersMap();
    const nowMs = Date.now();
    pruneExpiredRunOwners(owners, nowMs);
    const existing = owners.get(key);
    if (existing && !UUIDsEqual(existing.OwnerUserID, trimmedOwner)) {
        throw new Error(`Pipeline run ${pipelineRunID} is already registered to another owner`);
    }
    owners.set(key, { OwnerUserID: trimmedOwner, UpdatedAtMs: nowMs });
}

/**
 * Returns the registered owning user ID for a pipeline run, or `undefined` if unknown or expired.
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
    if (Date.now() - entry.UpdatedAtMs > DEFAULT_PIPELINE_RUN_OWNER_TTL_MS) {
        owners.delete(key);
        return undefined;
    }
    return entry.OwnerUserID;
}

/**
 * Removes the registered owner entry for a completed/errored pipeline run.
 */
export function ClearPipelineRunOwner(pipelineRunID: string): void {
    const key = normalizeRunKey(pipelineRunID);
    if (!key) {
        return;
    }
    getPipelineRunOwnersMap().delete(key);
}

/**
 * Clears all registered pipeline run owners. Intended for unit tests.
 */
export function ResetPipelineRunOwnersForTest(): void {
    getPipelineRunOwnersMap().clear();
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
            throw new Error('Authentication required to publish pipeline progress');
        }
        if (!pipelineRunID || !pipelineRunID.trim()) {
            throw new Error('pipelineRunID is required');
        }

        const registeredOwner = GetPipelineRunOwner(pipelineRunID);
        if (!isSystemUser && registeredOwner && !UUIDsEqual(registeredOwner, callerUserID)) {
            throw new Error(`Forbidden: caller does not own pipeline run ${pipelineRunID}`);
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
