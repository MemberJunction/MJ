/**
 * Streaming variant of the SearchKnowledge mutation. Uses GraphQL
 * subscriptions over the existing Apollo subscription transport (see
 * `plans/search-scopes-rag-plus/streaming-mechanism-decision.md` for the
 * decision rationale).
 *
 * Two-step protocol:
 *
 *   1. Caller invokes the `StreamScopedSearch` mutation with the same
 *      arguments as `SearchKnowledge`. The mutation returns a streamID
 *      (uuid) immediately and starts the search in the background.
 *   2. Caller subscribes to `SearchStreamEvents(streamID: $id)`. The
 *      server publishes events from `SearchEngine.streamSearch()` to the
 *      pubsub topic; the subscription's filter narrows to the requested
 *      streamID. The final event has `Phase = 'final'` (or 'error');
 *      consumers should unsubscribe after receiving it.
 *
 * Permission enforcement is identical to SearchKnowledge: each requested
 * scopeID is run through SearchScopePermissionResolver before the engine
 * is invoked. A denial publishes a single 'error' event and ends.
 *
 * 'provider' events are progress only — ProviderName, DurationMs and
 * ResultCount. They arrive before the engine's permission pass, so they never
 * carry a result: rows the caller's row filters would drop and unverified
 * external-index hits must not reach the client. Results arrive in 'fused'
 * and 'final'.
 */
import { Resolver, Mutation, Arg, Ctx, ObjectType, Field, Float, Int, ID, Subscription, Root, PubSub, PubSubEngine } from 'type-graphql';
import { v4 as uuidv4 } from 'uuid';
import { GraphQLJSON } from 'graphql-type-json';
import { AppContext } from '../types.js';
import { LogError, LogStatus, Metadata, UserInfo } from '@memberjunction/core';
import { ResolverBase } from '../generic/ResolverBase.js';
import {
    SearchEngine,
    SearchContext,
    GetSearchScopePermissionResolver,
    SearchStreamEvent,
} from '@memberjunction/search-engine';
import { MJAIAgentEntity } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { SearchKnowledgeResultItem, SearchScoreBreakdown, SearchSourceCounts } from './SearchKnowledgeResolver.js';
import { RefuseScopeLimitedPrincipals } from '../auth/scopeLimitedAccess.js';
import { StatusUpdateOwnerID, StatusUpdateOwnerKey } from '../generic/PushStatusResolver.js';

const SEARCH_STREAM_TOPIC = 'SEARCH_STREAM';

/**
 * Wire format for search stream events. We do not use a discriminated
 * union at the GraphQL level (type-graphql doesn't have first-class
 * support for union outputs in a clean way) — instead we use a Phase
 * discriminator and make the data fields nullable per phase.
 */
@ObjectType()
export class SearchStreamNotification {
    @Field(() => ID)
    StreamID: string;

    @Field()
    Phase: string; // 'provider' | 'fused' | 'reranked' | 'final' | 'error'

    /** Set on `provider` events. */
    @Field({ nullable: true })
    ProviderName?: string;

    /** Set on `provider` events. */
    @Field(() => Float, { nullable: true })
    DurationMs?: number;

    /**
     * Set on `fused`, `reranked` and `final` events. Always empty on a `provider` event: a provider's
     * hits arrive before the permission pass, so the stream reports only their count (`ResultCount`).
     */
    @Field(() => [SearchKnowledgeResultItem], { nullable: true })
    Results?: SearchKnowledgeResultItem[];

    /** Set on `provider` events: how many hits the provider returned, capped at `maxResults`. */
    @Field(() => Int, { nullable: true })
    ResultCount?: number;

    /** Set on `final` events. */
    @Field(() => SearchSourceCounts, { nullable: true })
    SourceCounts?: SearchSourceCounts;

    /** Set on `final` events. */
    @Field(() => Float, { nullable: true })
    ElapsedMs?: number;

    /** Set on `error` events. */
    @Field({ nullable: true })
    ErrorMessage?: string;
}

/**
 * Internal PubSub wire envelope carrying the initiating principal's owner key.
 * `OwnerKey` is strictly a server-side filter anchor and is NEVER exposed on the GraphQL schema.
 */
export interface SearchStreamTopicPayload extends SearchStreamNotification {
    /** Owner principal key (`StatusUpdateOwnerKey`), excluded from client-facing GraphQL output. */
    OwnerKey: string;
}

/**
 * Fail-closed subscription filter for `SearchStreamEvents` (F-12).
 * Delivers events only when BOTH `StreamID` matches AND the subscriber's principal key matches `OwnerKey`.
 */
export function SearchStreamEventsFilter({
    payload,
    args,
    context,
}: {
    payload: SearchStreamTopicPayload;
    args: { streamID: string };
    context?: AppContext;
}): boolean {
    if (!payload?.StreamID || !args?.streamID || !UUIDsEqual(payload.StreamID, args.streamID)) {
        return false;
    }
    const subscriberUser = context?.userPayload?.userRecord as UserInfo | undefined;
    const subscriberKey = StatusUpdateOwnerKey(subscriberUser);
    if (!subscriberKey || !payload.OwnerKey) {
        return false; // fail closed — missing identity on either side never delivers
    }
    return subscriberUser?.IsMagicLinkAnonymous
        ? payload.OwnerKey === subscriberKey
        : UUIDsEqual(payload.OwnerKey, subscriberKey);
}

@ObjectType()
export class SearchStreamStartResult {
    @Field()
    Success: boolean;

    @Field(() => ID)
    StreamID: string;

    @Field({ nullable: true })
    ErrorMessage?: string;
}

@RefuseScopeLimitedPrincipals()
@Resolver()
export class SearchKnowledgeStreamResolver extends ResolverBase {
    /**
     * Subscribe to events from a running streamScopedSearch. Scoped by both
     * `streamID` and the subscriber's authenticated principal key so one user
     * cannot eavesdrop on another user's search stream even by knowing its UUID.
     */
    @Subscription(() => SearchStreamNotification, {
        topics: SEARCH_STREAM_TOPIC,
        filter: SearchStreamEventsFilter,
    })
    SearchStreamEvents(
        @Root() notification: SearchStreamTopicPayload,
        @Arg('streamID', () => ID) _streamID: string,
    ): SearchStreamNotification {
        // Explicitly project public GraphQL fields so internal OwnerKey is never leaked
        return {
            StreamID: notification.StreamID,
            Phase: notification.Phase,
            ProviderName: notification.ProviderName,
            DurationMs: notification.DurationMs,
            Results: notification.Results,
            ResultCount: notification.ResultCount,
            SourceCounts: notification.SourceCounts,
            ElapsedMs: notification.ElapsedMs,
            ErrorMessage: notification.ErrorMessage,
        };
    }

    /**
     * Start a streaming search. Returns a streamID that the caller passes
     * to the SearchStreamEvents subscription. Permission checks are
     * performed before the stream begins; on rejection a single 'error'
     * event is published and the stream ends.
     */
    @Mutation(() => SearchStreamStartResult)
    async StreamScopedSearch(
        @Arg('query') query: string,
        @Arg('maxResults', () => Float, { nullable: true }) maxResults: number | undefined,
        @Arg('minScore', () => Float, { nullable: true }) minScore: number | undefined,
        @Arg('scopeIDs', () => [ID], { nullable: true }) scopeIDs: string[] | undefined,
        @Arg('searchContext', () => GraphQLJSON, { nullable: true }) searchContext: unknown,
        @Arg('agentID', () => ID, { nullable: true }) agentID: string | undefined,
        @PubSub() pubSub: PubSubEngine,
        @Ctx() { userPayload }: AppContext = {} as AppContext,
    ): Promise<SearchStreamStartResult> {
        const streamID = uuidv4();
        const startTime = Date.now();
        try {
            await this.CheckAPIKeyScopeAuthorization('search:execute', '*', userPayload);
            const currentUser = this.GetUserFromPayload(userPayload);
            if (!currentUser) {
                return { Success: false, StreamID: streamID, ErrorMessage: 'Unable to determine current user' };
            }

            // Phase 2A enforcement: validate every requested scope before
            // we kick the stream off. Same predicate / message as the
            // synchronous resolver — single source of truth.
            if (scopeIDs && scopeIDs.length) {
                const denial = await this.rejectForbiddenScopes(scopeIDs, currentUser, agentID,
                    (searchContext as SearchContext | undefined)?.PrimaryScopeRecordID ?? null);
                if (denial) {
                    // Mirror the synchronous resolver: surface denied attempts in
                    // the analytics dashboard so an admin tuning permissions can
                    // see them. Best-effort — failures are swallowed by the helper.
                    await SearchEngine.Instance.LogForbiddenSearch({
                        Query: query,
                        ScopeIDs: scopeIDs,
                        FailureReason: denial.auditReason,
                        StartTime: startTime,
                        ContextUser: currentUser,
                        AIAgentID: agentID ?? null,
                    });
                    return { Success: false, StreamID: streamID, ErrorMessage: denial.message };
                }
            }

            const ownerKey = StatusUpdateOwnerID(userPayload) || StatusUpdateOwnerKey(currentUser);

            // Kick off the stream in the background and return immediately.
            // The mutation resolves before any events are published — the
            // client must subscribe first to avoid missing the early ones.
            // (TODO Phase 2C v2: optionally buffer until first subscriber
            // arrives; today's contract is "subscribe before mutation
            // returns" which the SDK can enforce.)
            void this.runStream(streamID, {
                query,
                maxResults,
                minScore,
                scopeIDs,
                searchContext,
                agentID,
            }, currentUser, ownerKey, pubSub).catch(err => {
                const msg = err instanceof Error ? err.message : String(err);
                LogError(`StreamScopedSearch background failure: ${msg}`);
                const errorEnvelope: SearchStreamTopicPayload = {
                    StreamID: streamID,
                    Phase: 'error',
                    ErrorMessage: msg,
                    OwnerKey: ownerKey,
                };
                void pubSub.publish(SEARCH_STREAM_TOPIC, errorEnvelope);
            });

            return { Success: true, StreamID: streamID };
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`StreamScopedSearch start failed: ${msg}`);
            return { Success: false, StreamID: streamID, ErrorMessage: msg };
        }
    }

    /**
     * Runs the stream and publishes events. Always publishes a terminal
     * 'final' or 'error' so clients can confidently unsubscribe.
     */
    private async runStream(
        streamID: string,
        params: {
            query: string;
            maxResults?: number;
            minScore?: number;
            scopeIDs?: string[];
            searchContext: unknown;
            agentID?: string;
        },
        currentUser: UserInfo,
        ownerKey: string,
        pubSub: PubSubEngine,
    ): Promise<void> {
        const mappedContext: SearchContext | undefined = params.searchContext
            ? params.searchContext as SearchContext
            : undefined;
        try {
            for await (const ev of SearchEngine.Instance.streamSearch({
                Query: params.query,
                MaxResults: params.maxResults,
                MinScore: params.minScore,
                ScopeIDs: params.scopeIDs && params.scopeIDs.length ? params.scopeIDs : undefined,
                SearchContext: mappedContext,
                AIAgentID: params.agentID ?? null,
            }, currentUser)) {
                const notification: SearchStreamTopicPayload = {
                    ...this.toNotification(streamID, ev),
                    OwnerKey: ownerKey,
                };
                await pubSub.publish(SEARCH_STREAM_TOPIC, notification);
            }
            LogStatus(`StreamScopedSearch ${streamID} completed`);
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`StreamScopedSearch ${streamID} failed mid-stream: ${msg}`);
            const errorEnvelope: SearchStreamTopicPayload = {
                StreamID: streamID,
                Phase: 'error',
                ErrorMessage: msg,
                OwnerKey: ownerKey,
            };
            await pubSub.publish(SEARCH_STREAM_TOPIC, errorEnvelope);
        }
    }

    private toNotification(streamID: string, ev: SearchStreamEvent): SearchStreamNotification {
        // Reuse the same item shape as the synchronous resolver.
        const mapItem = (r: { ID: string; EntityName: string; RecordID: string; SourceType: string; ResultType: string; Title: string; Snippet: string; Score: number; ScoreBreakdown: SearchScoreBreakdown; Tags: string[]; EntityIcon?: string; RecordName?: string; MatchedAt: Date; RawMetadata?: string; ProviderId?: string; ProviderLabel?: string; ProviderIcon?: string }): SearchKnowledgeResultItem => ({
            ID: r.ID,
            EntityName: r.EntityName,
            RecordID: r.RecordID,
            SourceType: r.SourceType,
            ResultType: r.ResultType,
            Title: r.Title,
            Snippet: r.Snippet,
            Score: r.Score,
            ScoreBreakdown: r.ScoreBreakdown,
            Tags: r.Tags ?? [],
            EntityIcon: r.EntityIcon,
            RecordName: r.RecordName,
            MatchedAt: r.MatchedAt,
            RawMetadata: r.RawMetadata,
            ProviderId: r.ProviderId,
            ProviderLabel: r.ProviderLabel,
            ProviderIcon: r.ProviderIcon,
        });

        switch (ev.phase) {
            case 'provider':
                // Progress only. `ev.results` is never forwarded, whatever it holds: these hits have
                // not been through the permission pass.
                return {
                    StreamID: streamID,
                    Phase: 'provider',
                    ProviderName: ev.providerName,
                    DurationMs: ev.durationMs,
                    ResultCount: ev.resultCount,
                    Results: [],
                };
            case 'fused':
                return {
                    StreamID: streamID,
                    Phase: 'fused',
                    Results: ev.results.map(mapItem),
                };
            case 'reranked':
                return {
                    StreamID: streamID,
                    Phase: 'reranked',
                    ProviderName: ev.rerankerName,
                    Results: ev.results.map(mapItem),
                };
            case 'final':
                return {
                    StreamID: streamID,
                    Phase: 'final',
                    Results: ev.results.map(mapItem),
                    SourceCounts: ev.sourceCounts,
                    ElapsedMs: ev.elapsedMs,
                };
            case 'error':
                return {
                    StreamID: streamID,
                    Phase: 'error',
                    ProviderName: ev.providerName,
                    ErrorMessage: ev.error,
                };
        }
    }

    /** Mirrors the helper in SearchKnowledgeResolver — kept private to
     * avoid an inter-resolver coupling. If a third resolver ever needs
     * this, lift it into a shared util in `packages/SearchEngine`. */
    private async rejectForbiddenScopes(
        scopeIDs: string[],
        user: UserInfo,
        agentID: string | undefined,
        primaryScopeRecordID: string | null,
    ): Promise<{ message: string; auditReason: string } | undefined> {
        const agent = await this.loadAgent(agentID, user);
        // A NAMED PRINCIPAL THAT WOULD NOT LOAD IS A REFUSAL, NOT AN ABSENCE.
        //
        // `loadAgent` returns null both when no agentID was supplied and when the one supplied does
        // not exist. Conflating them means the agent rules never fire, and the raw client string is
        // then handed to Search() and bound into the expansion query unjudged.
        if (agentID && !agent) {
            LogStatus(`StreamScopedSearch denied: agent '${agentID}' was supplied but could not be loaded`);
            const msg = `Forbidden: AIAgentID '${agentID}' could not be loaded, so it cannot be judged.`;
            return { message: msg, auditReason: msg };
        }
        const resolver = GetSearchScopePermissionResolver();
        // THE TENANT BELONGS IN THE PERMISSION DECISION, NOT ONLY IN THE SEARCH.
        // `isGrantForTenant` DISCARDS a tenant-scoped row when the caller supplies no tenant —
        // including a tenant-scoped PermissionLevel='None', an explicit per-tenant deny. Omitting
        // the tenant here threw every such row away before the decision. The Scoped Search action
        // passes it; these paths now do too.
        for (const scopeID of scopeIDs) {
            const verdict = await resolver.ResolveEffectivePermission({
                User: user,
                SearchScopeID: scopeID,
                Agent: agent,
                PrimaryScopeRecordID: primaryScopeRecordID,
                ContextUser: user,
            });
            if (!verdict.Allowed) {
                // The log keeps the full reason; the CLIENT gets the id it sent plus the Source.
                // `verdict.Reason` names the principal, which is a name oracle over the catalogues.
                LogStatus(`StreamScopedSearch denied: ${verdict.Reason} (scope=${scopeID}, source=${verdict.Source})`);
                return {
                    message: `Forbidden: refused for ${agentID ? `AIAgentID '${agentID}'` : 'this user'} on scope '${scopeID}' (${verdict.Source}).`,
                    // The audit row is server-side: it keeps the FULL reason, names and all —
                    // matching the Scoped Search action's Forbidden rows.
                    auditReason: verdict.Reason ?? 'Permission denied',
                };
            }
            // Read level grants metadata visibility but not the right to run a
            // search. Mirror the SearchKnowledge resolver's gate so the streaming
            // path enforces the same Read=metadata-only rule.
            if (verdict.Level === 'Read') {
                const reason = `User '${user.Name}' has Read-level access on this scope, which permits metadata visibility but not search execution. Search or Manage is required to run a query.`;
                LogStatus(`StreamScopedSearch denied: ${reason} (scope=${scopeID}, source=${verdict.Source})`);
                return { message: `Forbidden: ${reason}`, auditReason: reason };
            }
        }
        return undefined;
    }

    /**
     * Loads the AIAgent record by ID. Returns null both when no agentID was
     * supplied and when the lookup fails — and the CALLERS distinguish those:
     * a supplied-but-unloadable id is REFUSED (an unjudged principal must not
     * reach the search or the listing), while "not supplied" means no agent
     * rules apply.
     */
    private async loadAgent(agentID: string | undefined, contextUser: UserInfo): Promise<MJAIAgentEntity | null> {
        if (!agentID) return null;
        try {
            const md = new Metadata(); // global-provider-ok: ResolverBase has no bound IMetadataProvider; contextUser is the per-request scope
            const agent = await md.GetEntityObject<MJAIAgentEntity>('MJ: AI Agents', contextUser);
            const loaded = await agent.Load(agentID);
            return loaded ? agent : null;
        } catch (err) {
            LogError(`StreamScopedSearch: failed to load agent ${agentID}: ${err instanceof Error ? err.message : String(err)}`);
            return null;
        }
    }
}
