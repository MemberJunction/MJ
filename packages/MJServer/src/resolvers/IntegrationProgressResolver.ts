/**
 * IntegrationProgressResolver — GraphQL subscription surface for long-running
 * integration events (plan.md §11).
 *
 * Exposes a SINGLE @Subscription topic carrying structured progress notifications
 * for every kind of integration run — metadata refresh, connector creation, sync,
 * and RSU — so a UI can stream live updates instead of polling
 * IntegrationTailRunEvents. Filtering by `runID`, `companyIntegrationID`, and `kind`
 * happens in the subscription filter, exactly like PipelineProgressResolver.
 *
 * Wiring through the MJ event system: server-side producers (the
 * IntegrationProgressEmitter, the connector-creation pipeline, the sync engine,
 * the RSU pipeline) call the exported {@link PublishIntegrationProgress} helper,
 * which forwards onto the same `PubSubManager` PubSub infrastructure that backs
 * PipelineProgress and cache-invalidation events — NOT a parallel mechanism.
 */
import { Resolver, Subscription, Root, ObjectType, Field, Int, Arg } from 'type-graphql';
import { LogError, Metadata, type UserInfo } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import type {
    IntegrationRunKind,
    IntegrationProgressEventType,
    IntegrationProgressLevel,
} from '@memberjunction/integration-progress-artifacts';
import { PubSubManager } from '../generic/PubSubManager.js';
import { RefuseImpersonationSessions, RefuseScopeLimitedPrincipals } from '../auth/scopeLimitedAccess.js';
import { GetImpersonationSession } from '../auth/impersonationGuard.js';
import { IsScopeLimitedPrincipal } from '../auth/scopeLimitedPrincipal.js';
import { GetReadOnlyProvider } from '../util.js';
import type { AppContext } from '../types.js';

/** Entity checked for read authorization on IntegrationProgress subscriptions. */
const ENTITY_COMPANY_INTEGRATION_RUNS = 'MJ: Company Integration Runs';

/**
 * The single PubSub topic all integration progress notifications ride. Mirrors
 * PIPELINE_PROGRESS_TOPIC — one topic, filtered per-subscriber by run/connector/kind.
 */
export const INTEGRATION_PROGRESS_TOPIC = 'INTEGRATION_PROGRESS';

/**
 * Logical channels (the "topic enum" of plan.md §11) a subscriber can scope to.
 * These map 1:1 onto a subset of {@link IntegrationRunKind} so a UI can subscribe
 * to, e.g., only sync progress without parsing every notification. Expressed as a
 * string union (per the union-types-over-enums convention) and surfaced over
 * GraphQL as a plain String argument/field.
 */
export type IntegrationProgressTopic =
    | 'MetadataRefresh'
    | 'ConnectorCreation'
    | 'Sync'
    | 'RSU';

/**
 * Maps an {@link IntegrationRunKind} (the vocabulary the emitter writes) onto the
 * coarser {@link IntegrationProgressTopic} channel a subscriber filters by. Kinds
 * without a dedicated channel resolve to `undefined` and only match unscoped
 * subscriptions.
 */
const RUN_KIND_TO_TOPIC: Readonly<Record<IntegrationRunKind, IntegrationProgressTopic | undefined>> = {
    Discovery: 'MetadataRefresh',
    Enrichment: 'MetadataRefresh',
    ConnectorCreation: 'ConnectorCreation',
    SyncRun: 'Sync',
    RSU: 'RSU',
    TableCreation: 'RSU',
    Other: undefined,
};

/** Resolve the logical channel for a run kind (helper kept tiny + testable). */
export function IntegrationProgressTopicForKind(kind: IntegrationRunKind): IntegrationProgressTopic | undefined {
    return RUN_KIND_TO_TOPIC[kind];
}

/**
 * A single integration progress notification pushed to the subscription topic.
 * Carries the structured shape plan.md §11 asks for — the subsystem-specific
 * `data` payload is serialized into `DataJSON` so the GraphQL field stays a scalar.
 */
@ObjectType()
export class IntegrationProgressNotification {
    /** The run this event belongs to (matches manifest.runID). */
    @Field(() => String)
    RunID: string;

    /** The connector (CompanyIntegration) the run is for, when known. */
    @Field(() => String, { nullable: true })
    CompanyIntegrationID?: string;

    /** What kind of run produced this event (IntegrationRunKind, as a string). */
    @Field(() => String)
    Kind: string;

    /** The logical channel this notification belongs to (IntegrationProgressTopic). */
    @Field(() => String, { nullable: true })
    Topic?: string;

    /** The progress event type (IntegrationProgressEventType, as a string). */
    @Field(() => String)
    EventType: string;

    /** Monotonic sequence number within the run. */
    @Field(() => Int)
    Seq: number;

    /** Free-form human message (optional). */
    @Field(() => String, { nullable: true })
    Message?: string;

    /** Stage name within the run (optional). */
    @Field(() => String, { nullable: true })
    Stage?: string;

    /** Severity level (info/warn/error/debug). */
    @Field(() => String, { nullable: true })
    Level?: string;

    /** Subsystem-specific structured payload, JSON-serialized. */
    @Field(() => String, { nullable: true })
    DataJSON?: string;
}

/**
 * Internal PubSub wire payload carrying server-side authorization metadata.
 * `OwnerUserID` and `CompanyIntegrationIDs` are intentionally NOT exposed as GraphQL `@Field()`s.
 */
export interface IntegrationProgressTopicPayload extends IntegrationProgressNotification {
    /** Authenticated user who initiated the run (server-side filter key only). */
    OwnerUserID?: string;
    /** Complete set of CompanyIntegrationIDs touched by this run (server-side filter key only). */
    CompanyIntegrationIDs?: readonly string[];
}

/**
 * Arguments the emitter/pipeline pass to {@link PublishIntegrationProgress}. The
 * helper derives `Topic` and serializes `Data`, so callers pass the raw event shape.
 */
export interface PublishIntegrationProgressArgs {
    RunID: string;
    Kind: IntegrationRunKind;
    EventType: IntegrationProgressEventType;
    Seq: number;
    CompanyIntegrationID?: string;
    CompanyIntegrationIDs?: readonly string[];
    OwnerUserID?: string;
    Message?: string;
    Stage?: string;
    Level?: IntegrationProgressLevel;
    Data?: Record<string, unknown>;
}

/** Checks whether `user` holds read access to `MJ: Company Integration Runs` (fail-closed). */
function userCanReadIntegrationRuns(user: UserInfo, context?: AppContext): boolean {
    const provider = context?.providers?.length
        ? GetReadOnlyProvider(context.providers, { allowFallbackToReadWrite: true })
        : undefined;
    const md = provider ?? Metadata.Provider;
    const entityInfo = md?.EntityByName?.(ENTITY_COMPANY_INTEGRATION_RUNS);
    if (entityInfo) {
        return entityInfo.GetUserPermisions(user)?.CanRead === true;
    }
    // Fail closed when entity metadata is unavailable unless caller is a sysadmin Owner
    return user.Type?.trim().toLowerCase() === 'owner';
}

function matchesRunId(payloadRunId: string | undefined, argRunId: string): boolean {
    if (!payloadRunId) return false;
    return UUIDsEqual(payloadRunId, argRunId) || payloadRunId === argRunId;
}

function matchesCompanyIntegrationId(payload: IntegrationProgressTopicPayload, argCompanyIntegrationId: string): boolean {
    const matchesId = (id: string): boolean =>
        UUIDsEqual(id, argCompanyIntegrationId) || id === argCompanyIntegrationId;
    if (Array.isArray(payload.CompanyIntegrationIDs) && payload.CompanyIntegrationIDs.length > 0) {
        if (!payload.CompanyIntegrationIDs.every(matchesId)) {
            return false;
        }
        return !payload.CompanyIntegrationID || matchesId(payload.CompanyIntegrationID);
    }
    if (payload.CompanyIntegrationID) {
        return matchesId(payload.CompanyIntegrationID);
    }
    return false;
}

/**
 * Fail-closed predicate used by the `@Subscription` filter (M9 / F-12) — exported for unit testing.
 * Enforces ALL of:
 * 1. At least one non-empty scoping argument (`runID`, `companyIntegrationID`, or `topic`) is required.
 * 2. Every supplied scoping argument must match the payload (using `.every` across `CompanyIntegrationIDs`).
 * 3. Caller must be authenticated (or System user), NOT scope-limited, and NOT impersonating.
 * 4. Caller must hold `CanRead` on `MJ: Company Integration Runs` (or be System user).
 * 5. Global/unscoped topic subscriptions (`topic` without `runID` or `companyIntegrationID`, or events
 *    lacking both `CompanyIntegrationID` and `OwnerUserID`) require `Owner` or `System` role (unless
 *    the payload is explicitly owned by the subscribing user).
 * 6. When `payload.OwnerUserID` is stamped, caller must be the run owner, an Owner/System admin, or System user.
 */
export function MatchesIntegrationSubscription(
    payload: IntegrationProgressTopicPayload,
    args: { runID?: string; companyIntegrationID?: string; topic?: string },
    context?: AppContext
): boolean {
    const runID = args?.runID?.trim();
    const companyIntegrationID = args?.companyIntegrationID?.trim();
    const topic = args?.topic?.trim();
    // Fail closed: disallow unscoped global firehose subscriptions
    if (!runID && !companyIntegrationID && !topic) {
        return false;
    }
    if (runID && !matchesRunId(payload?.RunID, runID)) return false;
    if (companyIntegrationID && !matchesCompanyIntegrationId(payload, companyIntegrationID)) return false;
    if (topic && payload?.Topic !== topic) return false;

    const userPayload = context?.userPayload;
    if (!userPayload) {
        return false;
    }
    if (userPayload.isSystemUser === true) {
        return true;
    }
    const user = userPayload.userRecord as UserInfo | undefined;
    if (
        !user ||
        !user.ID?.trim() ||
        IsScopeLimitedPrincipal(user) ||
        GetImpersonationSession(userPayload) !== null ||
        GetImpersonationSession(user) !== null
    ) {
        return false;
    }
    if (!userCanReadIntegrationRuns(user, context)) {
        return false;
    }
    const isAdminOrSystem =
        user.Type?.trim().toLowerCase() === 'owner' ||
        Boolean(user.UserRoles?.some((r) => r.Role?.trim().toLowerCase() === 'system'));
    const isRunOwner = Boolean(payload?.OwnerUserID && UUIDsEqual(payload.OwnerUserID, user.ID));
    const isTopicOnlySubscription = Boolean(topic) && !runID && !companyIntegrationID;
    if (isTopicOnlySubscription && !isAdminOrSystem && !isRunOwner) {
        return false;
    }
    if (!payload?.CompanyIntegrationID && !payload?.OwnerUserID && !isAdminOrSystem) {
        return false;
    }
    if (payload?.OwnerUserID && !isAdminOrSystem && !isRunOwner) {
        return false;
    }
    return true;
}

/**
 * Build the notification payload from publish args. Pure + side-effect free so the
 * shape (including JSON serialization + topic derivation) can be asserted in tests
 * without touching PubSub.
 */
export function BuildIntegrationProgressNotification(
    args: PublishIntegrationProgressArgs
): IntegrationProgressNotification {
    return {
        RunID: args.RunID,
        CompanyIntegrationID: args.CompanyIntegrationID,
        Kind: args.Kind,
        Topic: IntegrationProgressTopicForKind(args.Kind),
        EventType: args.EventType,
        Seq: args.Seq,
        Message: args.Message,
        Stage: args.Stage,
        Level: args.Level,
        DataJSON: serializeData(args.Data),
    };
}

/** JSON-serialize the subsystem payload, swallowing cyclic/serialization failures. */
function serializeData(data?: Record<string, unknown>): string | undefined {
    if (data == null) return undefined;
    try {
        return JSON.stringify(data);
    } catch (e) {
        LogError(`IntegrationProgressResolver: failed to serialize data payload: ${e}`);
        return undefined;
    }
}

/**
 * Publish an integration progress event onto the subscription topic. This is the
 * entry point server-side producers (IntegrationProgressEmitter, pipelines, sync
 * engine, RSU) call to push live updates to subscribed clients. Uses the shared
 * PubSubManager — the same infrastructure as PipelineProgress and cache events.
 *
 * Returns the published notification (handy for tests / logging); returns
 * undefined and logs if publishing fails (never throws into the producer path).
 */
export function PublishIntegrationProgress(
    args: PublishIntegrationProgressArgs
): IntegrationProgressNotification | undefined {
    try {
        const notification = BuildIntegrationProgressNotification(args);
        const topicPayload: IntegrationProgressTopicPayload = {
            ...notification,
            ...(args.OwnerUserID ? { OwnerUserID: args.OwnerUserID } : {}),
            ...(args.CompanyIntegrationIDs?.length ? { CompanyIntegrationIDs: [...args.CompanyIntegrationIDs] } : {}),
        };
        PubSubManager.Instance.Publish(INTEGRATION_PROGRESS_TOPIC, { ...topicPayload });
        return notification;
    } catch (e) {
        LogError(`PublishIntegrationProgress failed: ${e}`);
        return undefined;
    }
}

@RefuseScopeLimitedPrincipals()
@RefuseImpersonationSessions()
@Resolver()
export class IntegrationProgressResolver {
    /**
     * Subscribe to integration progress notifications. Requires at least one scoping
     * argument (`runID`, `companyIntegrationID`, or `topic`) and authorized read access
     * to `MJ: Company Integration Runs` (or run ownership).
     */
    @Subscription(() => IntegrationProgressNotification, {
        topics: INTEGRATION_PROGRESS_TOPIC,
        filter: ({ payload, args, context }: {
            payload: IntegrationProgressTopicPayload;
            args: { runID?: string; companyIntegrationID?: string; topic?: string };
            context?: AppContext;
        }) => MatchesIntegrationSubscription(payload, args, context),
    })
    IntegrationProgress(
        @Root() notification: IntegrationProgressTopicPayload,
        @Arg('runID', () => String, { nullable: true }) _runID?: string,
        @Arg('companyIntegrationID', () => String, { nullable: true }) _companyIntegrationID?: string,
        @Arg('topic', () => String, { nullable: true }) _topic?: string
    ): IntegrationProgressNotification {
        // Explicitly project public GraphQL fields so internal OwnerUserID/CompanyIntegrationIDs never leak
        return {
            RunID: notification.RunID,
            CompanyIntegrationID: notification.CompanyIntegrationID,
            Kind: notification.Kind,
            Topic: notification.Topic,
            EventType: notification.EventType,
            Seq: notification.Seq,
            Message: notification.Message,
            Stage: notification.Stage,
            Level: notification.Level,
            DataJSON: notification.DataJSON,
        };
    }
}

export default IntegrationProgressResolver;
