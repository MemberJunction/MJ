import { GraphQLError } from 'graphql';
import { Resolver, Subscription, Root, ObjectType, Field, Float, Mutation, Arg, Ctx, PubSub, PubSubEngine } from 'type-graphql';
import { v4 as uuidv4 } from 'uuid';
import { AppContext } from '../types.js';
import { LogStatus, LogError } from '@memberjunction/core';
import { IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import { ResolverBase } from '../generic/ResolverBase.js';
import { GetPipelineRunOwner, RegisterPipelineRunOwner } from './pipelineRunOwnerRegistry.js';

export {
    DEFAULT_PIPELINE_RUN_OWNER_TTL_MS,
    DEFAULT_MAX_PIPELINE_RUN_OWNERS_PER_USER,
    DEFAULT_MAX_PIPELINE_RUN_OWNERS_GLOBAL,
    DEFAULT_PIPELINE_RUN_PRUNE_INTERVAL_MS,
    ConfigurePipelineRunOwnerRegistry,
    RegisterPipelineRunOwner,
    GetPipelineRunOwner,
    ClearPipelineRunOwner,
    ResetPipelineRunOwnersForTest,
    type PipelineRunOwnerRegistryConfig,
    type RegisterPipelineRunOwnerOptions,
} from './pipelineRunOwnerRegistry.js';

const PIPELINE_PROGRESS_TOPIC = 'PIPELINE_PROGRESS';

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
     * Allocate a server-generated, owner-bound `pipelineRunID` for an authenticated caller.
     *
     * Clients MUST obtain a run ID through this mutation (or through a server-initiated pipeline
     * such as `VectorizeEntity` / `RunAutotagPipeline`) before calling `PublishPipelineProgress`.
     * Arbitrary client-chosen IDs cannot be claimed via `PublishPipelineProgress`, preventing
     * attacker-claims-first hijacking of another user's run ID.
     *
     * **Multi-node cluster caveat**: Ownership entries live in this Node process's global object
     * store. In multi-replica deployments without a shared backing store (e.g. Redis), route sticky
     * traffic or back `pipelineRunOwnerRegistry` with shared state so run creation and progress
     * publishing see the same owner record.
     */
    @Mutation(() => PipelineStartResult)
    async StartPipelineRun(
        @Ctx() { userPayload }: AppContext = {} as AppContext
    ): Promise<PipelineStartResult> {
        const isSystemUser = userPayload?.isSystemUser === true;
        const callerUserID = userPayload?.userRecord?.ID;
        if (!isSystemUser && !callerUserID) {
            throw new GraphQLError('Authentication required to start a pipeline run', {
                extensions: { code: 'UNAUTHENTICATED' },
            });
        }

        const pipelineRunID = uuidv4();
        if (callerUserID) {
            RegisterPipelineRunOwner(pipelineRunID, callerUserID, { ServerGenerated: true });
        }

        return {
            Success: true,
            PipelineRunID: pipelineRunID,
        };
    }

    /**
     * Publish a pipeline progress update. Requires an authenticated caller who either
     * holds system-user privileges OR is the pre-registered owner of `pipelineRunID`
     * (allocated via `StartPipelineRun` or a server-initiated pipeline).
     *
     * Client-initiated calls targeting an **unregistered** `pipelineRunID` from non-system
     * callers are rejected with `FORBIDDEN` so attackers cannot claim arbitrary run IDs first.
     *
     * **Multi-node cluster caveat**: Ownership checks consult this process's global object store.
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
        if (!isSystemUser) {
            if (!registeredOwner) {
                throw new GraphQLError(`Forbidden: pipeline run ${pipelineRunID} is not registered to caller`, {
                    extensions: { code: 'FORBIDDEN' },
                });
            }
            if (!UUIDsEqual(registeredOwner, callerUserID)) {
                throw new GraphQLError(`Forbidden: caller does not own pipeline run ${pipelineRunID}`, {
                    extensions: { code: 'FORBIDDEN' },
                });
            }
        }

        // Preserve the registered owner when present (including for system-user publishes).
        // When a system user publishes to an unregistered run, leave OwnerUserID unset so
        // PipelineProgressFilter delivers only to system subscribers and never claims the run slot.
        const ownerUserID = registeredOwner;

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
