import { Arg, Ctx, Field, ID, InputType, Mutation, ObjectType, PubSub, PubSubEngine, Resolver, Root, Subscription } from 'type-graphql';
import { UUIDsEqual } from '@memberjunction/global';
import {
    RedactRemoteOperationErrorMessage,
    type RemoteOpInvokeMode,
    type RemoteOpProgress,
    type UserInfo,
} from '@memberjunction/core';
import { LoadExternalPortalRemoteOperations } from '@memberjunction/core-entities-server';
import { ResolverBase } from '../generic/ResolverBase.js';
import { StatusUpdateOwnerID, StatusUpdateOwnerKey } from '../generic/PushStatusResolver.js';
import { AppContext } from '../types.js';
import { GetReadWriteProvider } from '../util.js';
import { RefuseImpersonationSessions } from '../auth/scopeLimitedAccess.js';
import { AssertNotImpersonationSession, GetImpersonationSession } from '../auth/impersonationGuard.js';
import { InstallRemoteOperationServerGovernance } from '../operations/RemoteOperationServerGovernance.js';
import { LoadSynthesizeArtifactFromSourcesOperation } from '../operations/SynthesizeArtifactFromSourcesServerOperation.js';
import { LoadArtifactComplianceAuditOperation } from '../operations/ArtifactComplianceAuditHelper.js';
import { LoadArtifactEvaluateAiFormulaOperation } from '../operations/ArtifactEvaluateAiFormulaServerOperation.js';
import { LoadArtifactGuestShareOperations } from '../operations/ArtifactGuestShareServerOperations.js';
import { LoadOfficeTransferOperations } from '../operations/OfficeTransferServerOperations.js';
import { LoadCanaryOperations } from '../operations/CanaryOperations.js';
import { LoadGetCanaryReportOperation } from '../operations/GetCanaryReportOperation.js';
import { LoadGetBenchmarkLeaderboardOperation } from '../operations/GetBenchmarkLeaderboardOperation.js';
import { LoadEntityBulkUpdateFieldOperation } from '../operations/EntityBulkUpdateFieldOperation.js';
import { LoadEntityBulkExecuteFieldRulesOperation } from '../operations/EntityBulkExecuteFieldRulesOperation.js';
import { LoadBulkEditSuggestRulesOperation } from '../operations/BulkEditSuggestRulesOperation.js';
import { LoadGraphRelatedContextOperations } from '../operations/GraphRelatedContextServerOperations.js';
import { LoadNotetakerRemoteOperations } from '@memberjunction/ai-agents';

LoadExternalPortalRemoteOperations();
LoadSynthesizeArtifactFromSourcesOperation();
LoadArtifactComplianceAuditOperation();
LoadArtifactEvaluateAiFormulaOperation();
LoadArtifactGuestShareOperations();
LoadOfficeTransferOperations();
LoadCanaryOperations();
LoadGetCanaryReportOperation();
LoadGetBenchmarkLeaderboardOperation();
LoadEntityBulkUpdateFieldOperation();
LoadEntityBulkExecuteFieldRulesOperation();
LoadBulkEditSuggestRulesOperation();
LoadGraphRelatedContextOperations();
LoadNotetakerRemoteOperations();

/** PubSub topic carrying RemoteOpProgress envelopes for attached over-the-wire callers (RO-3). */
const REMOTE_OP_PROGRESS_TOPIC = 'RemoteOperationProgress';

/** Input for the generic Remote Operation transport mutation. */
@InputType()
export class ExecuteRemoteOperationInput {
    @Field(() => String)
    operationKey!: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field(() => String)
    inputJSON!: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field(() => String)
    invokeMode!: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    /**
     * Optional client-generated channel id. When set (attached mode over the wire), the server publishes every
     * `RemoteOpProgress` the operation emits to the `RemoteOperationProgress` subscription filtered by this id,
     * so the caller's `onProgress` fires live while the operation runs. Omitted for sync / no-progress calls.
     */
    @Field(() => String, { nullable: true })
    progressChannelId?: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    /**
     * Optional structural contract fingerprint emitted by CodeGen (or supplied by the caller).
     * When provided, the server rejects requests whose fingerprint diverges from the server's
     * active operation contract with `ResultCode = 'CONTRACT_MISMATCH'`.
     */
    @Field(() => String, { nullable: true })
    contractFingerprint?: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query
}

/** One progress update published to the `RemoteOperationProgress` subscription. */
@ObjectType()
export class RemoteOperationProgressNotification {
    @Field(() => String)
    ChannelId!: string;

    /** JSON-serialized `RemoteOpProgress` payload. */
    @Field(() => String)
    ProgressJSON!: string;
}

/**
 * Internal PubSub envelope carrying the caller's principal owner key so subscriptions cannot cross-read.
 * Uses {@link StatusUpdateOwnerKey} so anonymous magic-link guests sharing `SHARED_ANONYMOUS_USER_ID`
 * are isolated by their per-session scope identity (`<userId>|<scopeIdentity>`).
 */
export interface RemoteOperationProgressTopicPayload extends RemoteOperationProgressNotification {
    OwnerKey: string;
}

/**
 * Fail-closed subscription filter for `RemoteOperationProgress` (F-12).
 * Matches `ChannelId` AND binds delivery to {@link StatusUpdateOwnerKey} so both named users and
 * anonymous magic-link guests sharing `SHARED_ANONYMOUS_USER_ID` are strictly isolated.
 */
export function RemoteOperationProgressFilter({
    payload,
    args,
    context,
}: {
    payload: RemoteOperationProgressTopicPayload;
    args: { channelId: string };
    context?: AppContext;
}): boolean {
    if (!payload?.ChannelId || !args?.channelId || payload.ChannelId !== args.channelId) {
        return false;
    }
    const subscriberUser = context?.userPayload?.userRecord as UserInfo | undefined;
    if (
        GetImpersonationSession(context?.userPayload) !== null ||
        GetImpersonationSession(subscriberUser) !== null
    ) {
        return false;
    }
    const subscriberKey = StatusUpdateOwnerKey(subscriberUser);
    if (!subscriberKey || !payload.OwnerKey) {
        return false; // fail closed — missing principal key on either side never delivers
    }
    // Anonymous owner keys include case-significant scope/visitor identity, so compare exactly.
    return subscriberUser?.IsMagicLinkAnonymous
        ? payload.OwnerKey === subscriberKey
        : UUIDsEqual(payload.OwnerKey, subscriberKey);
}

/** Result of the generic Remote Operation transport mutation. */
@ObjectType()
export class ExecuteRemoteOperationResultType {
    @Field(() => Boolean)
    success!: boolean;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field(() => String, { nullable: true })
    resultCode?: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field(() => String, { nullable: true })
    outputJSON?: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field(() => String, { nullable: true })
    handle?: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field(() => String, { nullable: true })
    errorMessage?: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query
}

/**
 * The single generic server entry point for Remote Operations on the primary GraphQL surface.
 *
 * All authorization, invokability, exposure-tier, principal-class, API-key scope (fail-closed),
 * `AuthorizationID`, input-size, contract-fingerprint, rate-limit, concurrency, timeout, error
 * redaction, and audit-logging gates run centrally inside `DispatchRemoteOperationInProcess`
 * (reached via `provider.RouteOperation(...)`), keyed by `Channel: 'GraphQL'`.
 */
@Resolver()
export class ExecuteRemoteOperationResolver extends ResolverBase {
    @RefuseImpersonationSessions()
    @Mutation(() => ExecuteRemoteOperationResultType)
    async ExecuteRemoteOperation(
        @Arg('input', () => ExecuteRemoteOperationInput) input: ExecuteRemoteOperationInput,
        @Ctx() ctx: AppContext,
        @PubSub() pubSub: PubSubEngine,
    ): Promise<ExecuteRemoteOperationResultType> {
        InstallRemoteOperationServerGovernance();
        AssertNotImpersonationSession(ctx.userPayload, 'ExecuteRemoteOperation');
        try {
            const key = input.operationKey?.trim();
            if (!key) {
                return fail('INVALID_OPERATION_KEY', 'operationKey is required');
            }

            const rawInputJson = input.inputJSON ?? '';
            const rawInputBytes = Buffer.byteLength(rawInputJson, 'utf8');

            let parsedInput: object | string | number | boolean | null;
            try {
                parsedInput = rawInputJson ? (JSON.parse(rawInputJson) as object | string | number | boolean | null) : {};
            } catch (e) {
                return fail('INVALID_INPUT_JSON', `Invalid input JSON: ${e instanceof Error ? e.message : String(e)}`);
            }

            const user = this.GetUserFromPayload(ctx.userPayload);
            if (!user) {
                return fail('NO_USER', 'Not authenticated');
            }

            const provider = GetReadWriteProvider(ctx.providers);

            // Attached over-the-wire (RO-3): forward each emitted RemoteOpProgress to the progress channel so a
            // remote caller's onProgress fires live. No-op when the caller didn't open a channel (sync calls).
            const progressOwnerKey = StatusUpdateOwnerID(ctx.userPayload) || StatusUpdateOwnerKey(user);
            const onProgress = input.progressChannelId
                ? (p: RemoteOpProgress) => {
                      if (!progressOwnerKey) {
                          return; // fail closed: an anonymous session without scope identity cannot publish progress
                      }
                      const envelope: RemoteOperationProgressTopicPayload = {
                          ChannelId: input.progressChannelId!,
                          OwnerKey: progressOwnerKey,
                          ProgressJSON: JSON.stringify(p),
                      };
                      void pubSub.publish(REMOTE_OP_PROGRESS_TOPIC, envelope);
                  }
                : undefined;

            const authMethod =
                ctx.userPayload?.AuthMethod ??
                (ctx.userPayload?.isSystemUser
                    ? 'System'
                    : ctx.userPayload?.apiKeyHash || ctx.userPayload?.apiKeyId
                      ? 'APIKey'
                      : user.IsMagicLinkAnonymous || user.MagicLinkScope
                        ? 'MagicLink'
                        : 'UserJWT');

            const result = await provider.RouteOperation(key, parsedInput, {
                user,
                mode: input.invokeMode as RemoteOpInvokeMode,
                onProgress,
                contractFingerprint: input.contractFingerprint?.trim(),
                requestOrigin: ctx.RequestOrigin,
                clientIp: ctx.ClientIp,
                sessionId: ctx.userPayload?.sessionId,
                apiKeyHash: ctx.userPayload?.apiKeyHash,
                Channel: 'GraphQL',
                AuthMethod: authMethod,
                IsSystemUser: ctx.userPayload?.isSystemUser,
                RawInputBytes: rawInputBytes,
                Endpoint: '/graphql',
                HttpMethod: 'POST',
                UserAgent: ctx.UserAgent,
            });

            return {
                success: result.Success,
                resultCode: result.ResultCode,
                outputJSON: result.Output !== undefined ? JSON.stringify(result.Output) : undefined,
                handle: result.Handle,
                errorMessage: result.ErrorMessage,
            };
        } catch (e) {
            return fail('ERROR', RedactRemoteOperationErrorMessage(e));
        }
    }

    /**
     * Subscription the client opens (with a self-generated `channelId`) immediately before calling
     * `ExecuteRemoteOperation` with the same id in `progressChannelId`. The server publishes one event per
     * `RemoteOpProgress` the operation emits; filtered by `channelId` so concurrent calls never interleave.
     */
    @RefuseImpersonationSessions()
    @Subscription(() => RemoteOperationProgressNotification, {
        topics: REMOTE_OP_PROGRESS_TOPIC,
        filter: RemoteOperationProgressFilter,
    })
    RemoteOperationProgress(
        @Root() notification: RemoteOperationProgressTopicPayload,
        @Arg('channelId', () => ID) _channelId: string,
    ): RemoteOperationProgressNotification {
        // Explicitly project public GraphQL fields so internal OwnerKey is never leaked
        return {
            ChannelId: notification.ChannelId,
            ProgressJSON: notification.ProgressJSON,
        };
    }
}

/** Builds a failed result. */
function fail(resultCode: string, errorMessage: string): ExecuteRemoteOperationResultType {
    return { success: false, resultCode, errorMessage };
}
