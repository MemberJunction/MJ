import { Resolver, Mutation, Query, Arg, Ctx, ObjectType, Field, PubSub, PubSubEngine, Subscription, Root, ResolverFilterData, ID, Int } from 'type-graphql';
import { AppContext, UserPayload } from '../types.js';
import { DatabaseProviderBase, EntityPermissionType, LogError, LogStatus, Metadata, RunView, UserInfo, IMetadataProvider, ServerOperationScopeManager } from '@memberjunction/core';
import { UserCache } from '@memberjunction/generic-database-provider';
import { MJConversationEntity, MJConversationDetailEntity, MJConversationDetailEntityExtended, MJConversationDetailAttachmentEntity, MJConversationDetailArtifactEntity, MJArtifactVersionEntity, MJAIAgentRequestEntity, ArtifactMetadataEngine, ArtifactPermissionEngine, ConversationEngine, ConversationWindowSourceRow, UserMayReadConversation } from '@memberjunction/core-entities';
import { RouteArtifact } from './artifact-routing.js';
import {
    ActiveAgentRunSnapshotService,
    AgentRunner,
    ArtifactToolManager,
    CanAgentOwnSubAgentConsults,
    DecisionDiscoveryCatalog,
    DecisionDiscoveryRunnableAgents,
    FormatUserFacingPauseMessage,
    HostAllowedAgentIDs,
    KeepHostAllowedAgents,
    LoadOpenSubAgentConsults,
    SIDE_QUESTION_THREAD_BOUNDARY_TAG,
} from '@memberjunction/ai-agents';
import {
    AttachmentData,
    ContinuationAnnouncementText,
    ConversationUtility,
    EDGE_PRE_DISCOVERY_DATA_KEY,
    ExecuteAgentResult,
    type FormResponseContent,
    MJAIAgentEntityExtended,
    MJAIAgentRunEntityExtended,
    SanitizeEdgePreDiscoveryHint,
    BuildTaskGraphStartDebug,
    SideQuestionExecutionContext,
} from '@memberjunction/ai-core-plus';
import { AIEngine } from '@memberjunction/aiengine';
import { ChatMessage, ChatMessageContent } from '@memberjunction/ai';
import { ResolverBase } from '../generic/ResolverBase.js';
import { AgentRunStatusPublisher } from './AgentRunStatusPublisher.js';
import { ProjectEntityObjectForCaller } from '../generic/fieldSecurityTransport.js';
import { StartLivenessPulse } from '../generic/FireAndForgetHeartbeat.js';
import { StatusUpdateOwnerID } from '../generic/PushStatusResolver.js';
import { RequireSystemUser } from '../directives/RequireSystemUser.js';
import { GetReadWriteProvider } from '../util.js';
import { ResolveWidgetGuestRunContext, ElevateUserPayload } from '../realtimeWidget/widgetGuestElevation.js';
import { RefuseImpersonationSessions, RefuseScopeLimitedPrincipals } from '../auth/scopeLimitedAccess.js';
import { AssertNotImpersonationSession } from '../auth/impersonationGuard.js';
import { IsScopeLimitedPrincipal } from '../auth/scopeLimitedPrincipal.js';
import { AuthorizeConversationTurn } from '../realtimeSessions/sessionAccess.js';
import { IsTrustedAgentRunCaller } from './agent-run-data-guard.js';
import { EscapeSQLString, IsValidUUID, MJLruCache, NormalizeUUID, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import { GetAttachmentService } from '@memberjunction/aiengine';
import { NotificationEngine } from '@memberjunction/notifications';

/**
 * Absolute server-side cap for inline content blocks emitted to the LLM, in
 * bytes. Defense in depth: even if an Artifact Type is configured for Inline
 * delivery, anything past this size falls back to the tool dispatch path with
 * a visible annotation on the manifest. Single source of truth — replaces the
 * pre-existing per-call MAX_INLINE_ARTIFACT_CHARS / maxInlineChars constants.
 */
const INLINE_SIZE_CAP = 100 * 1024;

interface ConversationParentLink {
    ParentID: string | null;
    ParentBranchID: string | null;
    IsSideQuestion: boolean;
}

/**
 * Bounded, provider-scoped LRU+TTL cache of `(Provider, ConversationID) -> { ParentID, ParentBranchID, IsSideQuestion }`.
 * Safe across requests because `SIDE_QUESTION` parent links and type membership are immutable after creation,
 * while provider scoping prevents cross-tenant leakage in multi-tenant servers and test runs.
 */
const MAX_PARENT_LINK_CACHE_ENTRIES = 2048;
const PARENT_LINK_CACHE_TTL_MS = 10 * 60_000;
const CONVERSATION_PARENT_LINK_CACHE = new MJLruCache<string, ConversationParentLink>({
    maxSize: MAX_PARENT_LINK_CACHE_ENTRIES,
    ttlMs: PARENT_LINK_CACHE_TTL_MS,
});
const PROVIDER_CACHE_IDS = new WeakMap<object, number>();
let nextProviderCacheId = 1;

function parentLinkCacheKey(provider: object, conversationId: string): string {
    let providerId = PROVIDER_CACHE_IDS.get(provider);
    if (providerId === undefined) {
        providerId = nextProviderCacheId++;
        PROVIDER_CACHE_IDS.set(provider, providerId);
    }
    return `${providerId}::${NormalizeUUID(conversationId)}`;
}

function isSideQuestionConversationType(provider: IMetadataProvider, typeId: string | null | undefined): boolean {
    const engine = ConversationEngine.GetProviderInstance<ConversationEngine>(provider, ConversationEngine) as ConversationEngine;
    return engine.IsSideQuestionTypeId(typeId);
}

const UNLINKED_FEEDBACK_STATUS_FILTER =
    "(Status='Requested' OR (Status IN ('Approved','Rejected','Responded') AND ResponseSource='Conversation' AND ResumingAgentRunID IS NULL))";

/** Progress metadata is an untyped bag. A run is an object that carries an ID field. */
function isAgentRunEntity(value: unknown): value is MJAIAgentRunEntityExtended {
    return typeof value === 'object' && value !== null && 'ID' in value;
}

/** What a conversation turn asks for, before its agent runs (see `RunAIAgentFromConversationDetail`). */
interface ConversationTurnRequest {
    UserMessageId: string;
    AgentId: string;
    MaxHistoryMessages: number;
    HistoryFrom?: Date;
    ReplyParentId?: string;
    AnnouncedByAgentId?: string;
    ReplyBranchId?: string | null;
}

@ObjectType()
export class AIAgentRunResult {
    @Field()
    success: boolean;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field({ nullable: true })
    errorMessage?: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field({ nullable: true })
    executionTimeMs?: number;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field()
    result: string; // JSON serialized ExecuteAgentResult with scalars only — case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query
}

@ObjectType()
export class AgentExecutionProgress {
    @Field()
    currentStep: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field({ nullable: true })
    percentage?: number;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field()
    message: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field({ nullable: true })
    agentName?: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field({ nullable: true })
    agentType?: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field({ nullable: true })
    stepCount?: number;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field({ nullable: true })
    hierarchicalStep?: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query
}

@ObjectType()
export class AgentStreamingContent {
    @Field()
    content: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field()
    isPartial: boolean;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field({ nullable: true })
    stepName?: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field({ nullable: true })
    agentName?: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    /**
     * Content discriminator passed through from the agent's streaming chunk (see
     * `AgentExecutionStreamingCallback` in @memberjunction/ai-core-plus).
     * 'final-response' marks user-facing reply deltas the conversation client
     * accumulates + renders into the message bubble; chunks without a kind are
     * raw prompt output (e.g. a Loop agent's JSON turn envelope) and are not
     * rendered by the conversation client.
     */
    @Field({ nullable: true })
    kind?: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query
}

@ObjectType()
export class AgentExecutionStepSummary {
    @Field()
    stepId: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field()
    stepName: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field({ nullable: true })
    agentName?: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field({ nullable: true })
    agentType?: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field()
    startTime: Date;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field({ nullable: true })
    endTime?: Date;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field()
    status: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field({ nullable: true })
    result?: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query
}

@ObjectType()
export class AgentPartialResult {
    @Field()
    currentStep: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field({ nullable: true })
    partialOutput?: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query
}

@ObjectType()
export class AgentExecutionStreamMessage {
    @Field(() => ID)
    sessionId: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field(() => ID)
    agentRunId: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field()
    type: 'progress' | 'streaming' | 'partial_result' | 'complete';  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field({ nullable: true })
    progress?: AgentExecutionProgress;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field({ nullable: true })
    streaming?: AgentStreamingContent;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field({ nullable: true })
    partialResult?: AgentPartialResult;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field()
    timestamp: Date;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    // Not a GraphQL field - used internally for streaming
    agentRun?: any;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

    // Not a GraphQL field - used for completion routing to correct conversation detail
    conversationDetailId?: string;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
}





@Resolver()
export class RunAIAgentResolver extends ResolverBase {
    /**
     * Tracks `userPayload` instances originating from interactive user mutations (`RunAIAgent` and
     * `RunAIAgentFromConversationDetail` without API key or widget guest elevation) that may expose
     * `Handoff` and follow returned handoff decisions.
     */
    private readonly handoffEligiblePayloads = new WeakSet<object>();

    /**
     * Sanitize ExecuteAgentResult for JSON serialization
     * Removes circular references and non-serializable objects
     */
    private sanitizeAgentResult(result: ExecuteAgentResult, recipient?: UserInfo): any {
        const sanitized: any = {
            success: result.success,
            payload: result.payload,
            responseForm: result.responseForm,
            actionableCommands: result.actionableCommands,
            automaticCommands: result.automaticCommands,
            errorMessage: result.agentRun?.ErrorMessage,
            finalStep: result.agentRun?.FinalStep,
            cancelled: result.agentRun?.Status === 'Cancelled',
            cancellationReason: result.agentRun?.CancellationReason,
            feedbackRequestId: result.feedbackRequestId,
            handoff: result.handoff
        };

        // Safely extract agent run data using GetAll() for proper serialization
        if (result.agentRun && typeof result.agentRun.GetAll === 'function') {
            // GetAll() for the full serialized object including extended properties, projected for
            // the recipient: the run comes from the agent engine, not from a load bound to them
            sanitized.agentRun = ProjectEntityObjectForCaller(result.agentRun, recipient);
            // Keep raw runaway-governance telemetry (e.g. `Progress Stalled (score=...)`) in DB/logs
            // while sending the friendly plain-English message to live chat clients so they never
            // render or overwrite ConversationDetail.Message with raw diagnostic metrics.
            if (sanitized.agentRun && (result.paused || result.agentRun.Status === 'Paused')) {
                sanitized.agentRun.Message = FormatUserFacingPauseMessage(result);
            }
        }
        else {
            // shouldn't ever get here
            console.error('❌ Unexpected agent run structure:', result.agentRun);
        }

        return sanitized;
    }


    /**
     * Parse and validate JSON input
     */
    private parseJsonInput(jsonString: string | undefined, fieldName: string): any {
        if (!jsonString) return {};

        try {
            return JSON.parse(jsonString);
        } catch (parseError) {
            throw new Error(`Invalid JSON in ${fieldName}: ${(parseError as Error).message}`);
        }
    }

    /**
     * Extract the user message from the messages array
     * Looks for the last user message in the conversation
     */
    private extractUserMessage(messages: any[]): string | undefined {
        if (!Array.isArray(messages) || messages.length === 0) {
            return undefined;
        }

        // Find the last user message in the array
        for (let i = messages.length - 1; i >= 0; i--) {
            const msg = messages[i];
            if (msg && msg.role === 'user' && msg.content) {
                return msg.content;
            }
        }

        return undefined;
    }

    /**
     * Validate the agent entity
     */
    private async validateAgent(agentId: string, currentUser: any): Promise<MJAIAgentEntityExtended> {
        // Use AIEngine to get cached agent data
        await AIEngine.Instance.Config(false, currentUser);
        
        // Find agent in cached collection
        const agentEntity = AIEngine.Instance.GetAgentByID(agentId);
        
        if (!agentEntity) {
            throw new Error(`AI Agent with ID ${agentId} not found`);
        }

        // Check if agent is active
        if (agentEntity.Status !== 'Active') {
            throw new Error(`AI Agent "${agentEntity.Name}" is not active (Status: ${agentEntity.Status})`);
        }

        // Enforce agent run permissions for the calling user
        if (currentUser && typeof AIEngine.Instance.CanUserRunAgent === 'function') {
            const canRun = await AIEngine.Instance.CanUserRunAgent(agentEntity.ID, currentUser);
            if (!canRun) {
                throw new Error(`User does not have permission to run AI Agent "${agentEntity.Name}" (${agentEntity.ID})`);
            }
        }

        return agentEntity;
    }

    /**
     * Strips or sanitizes untrusted `EdgePreDiscoveryHint` entries from incoming GraphQL `data`
     * against the user's server-verified runnable & directly-discoverable agents (and optional
     * host allow-list) so forged or unauthorized agent IDs never propagate past the resolver.
     */
    private async sanitizeEdgePreDiscoveryInData(
        parsedData: Record<string, unknown> | undefined,
        runningAgentId: string,
        currentUser: UserInfo
    ): Promise<Record<string, unknown> | undefined> {
        if (!parsedData || !(EDGE_PRE_DISCOVERY_DATA_KEY in parsedData)) {
            return parsedData;
        }
        const runnable = await DecisionDiscoveryRunnableAgents(AIEngine.Instance.Agents, currentUser);
        const catalog = KeepHostAllowedAgents(
            DecisionDiscoveryCatalog(runnable, runningAgentId),
            HostAllowedAgentIDs(parsedData)
        );
        const sanitized = SanitizeEdgePreDiscoveryHint(parsedData[EDGE_PRE_DISCOVERY_DATA_KEY], catalog);
        const nextData: Record<string, unknown> = { ...parsedData };
        if (sanitized) {
            nextData[EDGE_PRE_DISCOVERY_DATA_KEY] = sanitized;
        } else {
            delete nextData[EDGE_PRE_DISCOVERY_DATA_KEY];
        }
        return nextData;
    }

    /**
     * Internal method that handles the core AI agent execution logic.
     * This method is called by both the regular and system user resolvers.
     * @private
     */
    private async executeAIAgent(
        p: DatabaseProviderBase,
        dataSource: any,
        agentId: string,
        userPayload: UserPayload,
        messagesJson: string,
        sessionId: string,
        pubSub: PubSubEngine,
        data?: string,
        payload?: string,
        templateData?: string,
        lastRunId?: string,
        autoPopulateLastRunPayload?: boolean,
        configurationId?: string,
        conversationDetailId?: string,
        createArtifacts: boolean = false,
        createNotification: boolean = false,
        sourceArtifactId?: string,
        sourceArtifactVersionId?: string,
        /** LATENCY OPT #2: Pre-resolved conversationId avoids redundant DB load in AgentRunner */
        conversationId?: string,
        /** Optional external ref the caller can read to observe the agent run as it becomes available
         *  (used by the fire-and-forget liveness pulse to enrich heartbeats with the run id/status). */
        runRef?: { current: MJAIAgentRunEntityExtended | null },
        /** Per-request Plan Mode toggle — threaded into ExecuteAgentParams.planMode (root-agent HITL gate). */
        planMode?: boolean,
        /** Skill IDs the user requested (via `/skill-name`) — threaded into ExecuteAgentParams.requestedSkillIDs.
         *  The framework intersects them with the agent's accepted skills AND the user's Run permission. */
        requestedSkillIDs?: string[],
        /** JSON `{ paused?: boolean }` — seeds `$.debug` on a submitted task graph at insert. */
        taskGraphDebug?: string,
        /** History floor for a conversation run — threaded into ExecuteAgentParams.ConversationHistoryFrom,
         *  so the framework's own conversation reads (retrieval tools, artifacts, compaction) honour it too. */
        conversationHistoryFrom?: Date,
        /** ExecuteAgentParams.TrustReservedRunData: true only for a caller IsTrustedAgentRunCaller accepts. */
        trustReservedRunData: boolean = false,
        /** The conversation branch of the run — threaded into ExecuteAgentParams.ConversationBranchID. */
        conversationBranchId?: string | null,
        /** The reply row this request created on the server for the run (`conversationDetailId` is its ID). The run
         *  writes into this instance, so its writes carry the server-authored marker and the user it was made as. */
        replyDetail?: MJConversationDetailEntityExtended,
        /** Optional explicit handoff override; defaults to whether the caller registered `userPayload` as interactive. */
        followHandoffs?: boolean,
        /** Side-question isolation & live snapshot context, when running inside a child Side Question thread. */
        sideQuestionContext?: SideQuestionExecutionContext
    ): Promise<AIAgentRunResult> {
        const startTime = Date.now();
        // Best-effort handle for persistInFlightAgentFailure. Populated from a
        // progress event carrying metadata.agentRun, or from the successful
        // result. A throw before the first such event leaves this null, so the
        // run is not marked Failed — the early-failure case we most want to
        // persist, but we have no run object yet.
        const agentRunRef = runRef ?? { current: null as MJAIAgentRunEntityExtended | null };
        // The publisher owns every status message, including the failure completion the catch below sends.
        const statusPublisher = new AgentRunStatusPublisher(pubSub, userPayload, sessionId, conversationDetailId);
        let currentPublisher = statusPublisher;

        try {
            LogStatus(`=== RUNNING AI AGENT FOR ID: ${agentId} ===`);

            // Parse and validate messages
            const parsedMessages = this.parseJsonInput(messagesJson, 'messages');
            if (!Array.isArray(parsedMessages)) {
                throw new Error('Messages must be an array');
            }

            // Extract user message from messages array (needed when conversationDetailId not provided)
            const userMessage = this.extractUserMessage(parsedMessages);

            // Parse data contexts
            const rawParsedData = this.parseJsonInput(data, 'data');
            const parsedTemplateData = this.parseJsonInput(templateData, 'templateData');

            // Get and validate current user
            const currentUser = this.GetUserFromPayload(userPayload);
            if (!currentUser) {
                throw new Error('Unable to determine current user');
            }

            // Validate agent
            const agentEntity = await this.validateAgent(agentId, currentUser);

            // Server remains guard of truth: strip/sanitize any untrusted client EdgePreDiscoveryHint
            // at the GraphQL ingress boundary before passing data into AgentRunner / BaseAgent.
            const parsedData = await this.sanitizeEdgePreDiscoveryInData(rawParsedData, agentEntity.ID, currentUser);

            // Create AI agent runner with the per-request isolated provider so all agent DB operations
            // (AIAgentRun, AIAgentRunSteps, AIAgentRequests, AIPromptRuns) never share the global
            // singleton's transaction state with concurrent requests (e.g. conversation deletes).
            const agentRunner = new AgentRunner(p);

            console.log(`🚀 Starting agent execution with sessionId: ${sessionId}`);

            // The publisher owns every status message. The resolver still copies the run into
            // agentRunRef, including noise steps, for the fire-and-forget liveness pulse.
            const sourcePublisher = statusPublisher;

            // A widget- or guest-hosted run must not get a handoffChain unless the host also passes an
            // allow-list under trusted run data.
            const effectiveFollowHandoffs = followHandoffs ?? this.handoffEligiblePayloads.has(userPayload);
            const isGuestOrWidgetUser = Boolean(
                currentUser.IsMagicLinkAnonymous || currentUser.WidgetGuestContext
            );
            const allowHandoff = effectiveFollowHandoffs && (
                !isGuestOrWidgetUser
                || (trustReservedRunData && HostAllowedAgentIDs(parsedData) !== undefined)
            );

            const sourceParams = {
                agent: agentEntity,
                conversationMessages: [...parsedMessages],
                payload: payload ? SafeJSONParse(payload) : undefined,
                contextUser: currentUser,
                sessionID: sessionId,
                onProgress: (progress: Parameters<AgentRunStatusPublisher['OnProgress']>[0]) => {
                    const fromEvent = progress.metadata?.agentRun;
                    if (isAgentRunEntity(fromEvent)) {
                        agentRunRef.current = fromEvent;
                    }
                    sourcePublisher.OnProgress(progress);
                },
                onStreaming: sourcePublisher.OnStreaming,
                lastRunId: lastRunId,
                autoPopulateLastRunPayload: autoPopulateLastRunPayload,
                configurationId: configurationId,
                planMode: planMode,
                requestedSkillIDs: requestedSkillIDs,
                taskGraphDebug: parseTaskGraphDebug(taskGraphDebug),
                ConversationHistoryFrom: conversationHistoryFrom,
                ...(conversationBranchId ? { ConversationBranchID: conversationBranchId } : {}),
                ...(allowHandoff ? { handoffChain: [] as string[] } : {}),
                ...(sideQuestionContext ? { SideQuestionContext: sideQuestionContext } : {}),
                data: parsedData,
                // Whether the run may read the reserved data keys (scope, agent-type params); BaseAgent drops them otherwise.
                TrustReservedRunData: trustReservedRunData,
                context: {
                    dataSource: dataSource
                }
            };

            // Execute the agent in conversation context - handles conversation, artifacts, etc.
            const conversationResult = await agentRunner.RunAgentInConversation(sourceParams, {
                conversationDetailId: conversationDetailId, // Use existing if provided
                agentResponseDetail: replyDetail, // the reply row this request created, when it did
                conversationId: conversationId, // LATENCY OPT #2: pre-resolved to skip redundant load in AgentRunner
                userMessage: userMessage, // Provide user message when conversationDetailId not provided
                createArtifacts: createArtifacts || false,
                sourceArtifactId: sourceArtifactId,
                // A widget guest runs as the system user, but its conversation stays the guest's to write (MJ#4791).
                ConversationWriter: userPayload.ElevatedFrom,
            });

            let result = conversationResult.agentResult;
            // Use agent response detail ID if available, otherwise fall back to user message detail ID
            const finalConversationDetailId = conversationResult.agentResponseDetailId || conversationResult.userMessageDetailId;
            const artifactInfo = conversationResult.artifactInfo;

            // Update agent run ref once available
            if (result.agentRun) {
                agentRunRef.current = result.agentRun;
            }

            await this.runPostExecutionNotifications(
                result,
                artifactInfo,
                conversationResult.conversationId,
                finalConversationDetailId,
                lastRunId,
                userMessage,
                createNotification,
                currentUser,
                pubSub,
                userPayload,
                p,
                agentEntity.ID,
                conversationBranchId ?? null
            );

            let handoffPublishedFinal = false;
            if (allowHandoff && result.handoff && conversationResult.conversationId && conversationResult.agentResponseDetailId) {
                const outcomes = await agentRunner.FollowHandoffs({
                    params: { ...sourceParams, conversationMessages: parsedMessages },
                    sourceResult: result,
                    conversationId: conversationResult.conversationId,
                    sourceConversationDetailId: conversationResult.agentResponseDetailId,
                    createArtifacts: createArtifacts || false,
                    ConversationWriter: userPayload.ElevatedFrom,
                    sourceConversationDetail: replyDetail,
                    hooks: {
                        OnHopStart: (hop, previousRun) => {
                            const prevSanitized = JSON.stringify(this.sanitizeAgentResult(previousRun.agentResult, currentUser));
                            currentPublisher.PublishFinal(
                                previousRun.agentResult,
                                previousRun.agentResult.agentRun?.ConversationDetailID ?? previousRun.conversationDetailId,
                                prevSanitized
                            );
                            currentPublisher = new AgentRunStatusPublisher(
                                pubSub,
                                userPayload,
                                sessionId,
                                hop.targetConversationDetailId
                            );
                            return {
                                onProgress: (progress) => {
                                    const fromEvent = progress.metadata?.agentRun;
                                    if (isAgentRunEntity(fromEvent)) {
                                        agentRunRef.current = fromEvent;
                                    }
                                    currentPublisher.OnProgress(progress);
                                },
                                onStreaming: currentPublisher.OnStreaming,
                            };
                        },
                        OnHopEnd: async (_hop, outcome) => {
                            if (!outcome.agentResult) {
                                return;
                            }
                            if (outcome.agentResult.agentRun) {
                                agentRunRef.current = outcome.agentResult.agentRun;
                            }
                            await this.runPostExecutionNotifications(
                                outcome.agentResult,
                                outcome.artifactInfo,
                                conversationResult.conversationId,
                                outcome.targetConversationDetailId,
                                undefined,
                                undefined,
                                createNotification,
                                currentUser,
                                pubSub,
                                userPayload,
                                p
                            );
                        },
                    },
                });
                const lastOutcome = outcomes[outcomes.length - 1];
                if (lastOutcome?.error) {
                    const executionTime = Date.now() - startTime;
                    currentPublisher.PublishFailure(lastOutcome.targetConversationDetailId, lastOutcome.error);
                    LogError(`AI Agent handoff hop failed: ${lastOutcome.error}`);
                    return {
                        success: false,
                        errorMessage: lastOutcome.error,
                        executionTimeMs: executionTime,
                        result: JSON.stringify({ success: false, errorMessage: lastOutcome.error })
                    };
                }
                if (lastOutcome?.agentResult) {
                    const lastHopSanitized = JSON.stringify(this.sanitizeAgentResult(lastOutcome.agentResult, currentUser));
                    currentPublisher.PublishFinal(
                        lastOutcome.agentResult,
                        lastOutcome.agentResult.agentRun?.ConversationDetailID ?? lastOutcome.targetConversationDetailId,
                        lastHopSanitized
                    );
                    handoffPublishedFinal = true;
                }
            }

            const executionTime = Date.now() - startTime;

            // Create sanitized payload for JSON serialization (always tied to the source detail)
            const sanitizedResult = this.sanitizeAgentResult(result, currentUser);
            const returnResult = JSON.stringify(sanitizedResult);

            // Publish final events with enriched result data when no handoff hop already finalized via OnHopStart
            if (!handoffPublishedFinal) {
                currentPublisher.PublishFinal(result, result.agentRun?.ConversationDetailID, returnResult);
            }

            // Log completion
            if (result.success) {
                LogStatus(`=== AI AGENT RUN COMPLETED FOR: ${agentEntity.Name} (${executionTime}ms) ===`);
            } else {
                LogError(`AI Agent run failed for ${agentEntity.Name}: ${result.agentRun?.ErrorMessage}`);
            }

            return {
                success: result.success,
                errorMessage: result.agentRun?.ErrorMessage || undefined,
                executionTimeMs: executionTime,
                result: returnResult
            };

        } catch (error) {
            const executionTime = Date.now() - startTime;
            LogError(`AI Agent run failed:`, undefined, error);
            // Never dereference a non-Error throw: this catch must not itself throw, since executeAIAgent resolves on
            // every failure (executeAgentInBackground relies on it).
            const errorMessage = (error instanceof Error && error.message) || 'Unknown error occurred';

            // Fire-and-forget clients otherwise leave the run Running and the
            // conversation detail In-Progress (Explorer red-pill timer).
            await this.persistInFlightAgentFailure(p, userPayload, agentRunRef.current, conversationDetailId, errorMessage, replyDetail);
            // A fire-and-forget client has only this message to learn the run ended: without it, it waits out its
            // idle timeout and then reconciles the run as a success. Published after the rows are closed, so a
            // client that reloads the reply on this message reads the error. PublishFinal is the try's last step
            // that can throw, so a run gets one completion or the other, never both.
            statusPublisher.PublishFailure(conversationDetailId, errorMessage);

            const errorResult = {
                success: false,
                errorMessage,
                executionTimeMs: executionTime
            };
            
            return {
                success: false,
                errorMessage: errorResult.errorMessage,
                executionTimeMs: executionTime,
                result: JSON.stringify(errorResult)
            };
        } finally {
            currentPublisher.Dispose();
            if (currentPublisher !== statusPublisher) {
                statusPublisher.Dispose();
            }
        }
    }

    /**
     * LATENCY OPTIMIZATION (Opt #6): Runs the three independent post-execution notification/sync
     * operations in parallel via `Promise.all` (shared by the initial run and each handoff hop):
     * 1. `syncFeedbackRequestFromConversation` — links a prior Chat-step feedback request to the new run.
     * 2. `sendFeedbackRequestNotification` — sends an in-app/email/SMS notification when paused for human input.
     * 3. `createCompletionNotification` — sends an in-app/email/SMS notification when an artifact was created.
     */
    private async runPostExecutionNotifications(
        result: ExecuteAgentResult,
        artifactInfo: { artifactId: string; versionId: string; versionNumber: number } | undefined,
        conversationId: string,
        conversationDetailId: string | undefined,
        lastRunId: string | undefined,
        userMessage: string | undefined,
        createNotification: boolean,
        currentUser: UserInfo,
        pubSub: PubSubEngine,
        userPayload: UserPayload,
        provider: IMetadataProvider,
        conversationAgentId?: string,
        conversationBranchId?: string | null
    ): Promise<void> {
        const postExecutionOps: Promise<void>[] = [];

        if (result.agentRun?.ID) {
            if (lastRunId) {
                postExecutionOps.push(
                    this.syncFeedbackRequestFromConversation(lastRunId, result.agentRun.ID, userMessage, currentUser, provider)
                );
            } else if (conversationId && conversationAgentId) {
                postExecutionOps.push(
                    this.syncFeedbackRequestForUnchainedConversationTurn(
                        conversationId,
                        conversationAgentId,
                        conversationBranchId ?? null,
                        result.agentRun.ID,
                        userMessage,
                        currentUser,
                        provider
                    )
                );
            }
        }

        if (result.feedbackRequestId) {
            postExecutionOps.push(
                this.sendFeedbackRequestNotification(result, currentUser, pubSub, userPayload)
            );
        }

        if (
            createNotification
            && result.success
            && artifactInfo
            && artifactInfo.artifactId
            && artifactInfo.versionId
            && artifactInfo.versionNumber
            && conversationDetailId
        ) {
            postExecutionOps.push(
                this.createCompletionNotification(
                    result.agentRun,
                    {
                        artifactId: artifactInfo.artifactId,
                        versionId: artifactInfo.versionId,
                        versionNumber: artifactInfo.versionNumber
                    },
                    conversationId,
                    conversationDetailId,
                    currentUser,
                    pubSub,
                    userPayload
                )
            );
        }

        if (postExecutionOps.length > 0) {
            await Promise.all(postExecutionOps);
        }
    }

    /**
     * When executeAIAgent throws after the run/detail exist, close them so Explorer
     * does not leave a red-pill timer on Status=Running / ConversationDetail In-Progress.
     */
    private async persistInFlightAgentFailure(
        provider: DatabaseProviderBase,
        userPayload: UserPayload,
        run: MJAIAgentRunEntityExtended | null | undefined,
        conversationDetailId: string | undefined,
        errorMessage: string,
        /** The run's reply row, when this request created it: written in place, as the server. */
        replyDetail?: MJConversationDetailEntityExtended
    ): Promise<void> {
        try {
            if (run && run.Status === 'Running') {
                await run.EnsureSaveComplete();
                run.Status = 'Failed';
                run.ErrorMessage = errorMessage;
                run.CompletedAt = new Date();
                if (!(await run.Save())) {
                    LogError(`Failed to persist Failed status on in-flight AIAgentRun ${run.ID}`);
                }
            }
            const user = this.GetUserFromPayload(userPayload);
            if (!user) {
                return;
            }
            if (conversationDetailId) {
                const detail = replyDetail ?? await provider.GetEntityObject<MJConversationDetailEntity>(
                    'MJ: Conversation Details',
                    user
                );
                await detail.EnsureSaveComplete(); // the run may still be saving into the same reply instance
                if (await detail.Load(conversationDetailId) && detail.Status === 'In-Progress') {
                    await detail.EnsureSaveComplete();
                    detail.Status = 'Error';
                    detail.Message = errorMessage;
                    detail.Error = errorMessage;
                    if (!(await detail.Save())) {
                        LogError(
                            `Failed to persist Error on conversation detail ${conversationDetailId}: ` +
                                `${detail.LatestResult?.CompleteMessage?.trim() || 'no failure detail recorded'}`,
                        );
                    }
                }
            }
        } catch (persistError) {
            LogError(`persistInFlightAgentFailure failed: ${persistError}`, undefined, persistError);
        }
    }

    /**
     * Public mutation for regular users to run AI agents with authentication.
     * Supports fire-and-forget mode to avoid Azure proxy timeouts on long-running agent executions.
     */
    @RefuseScopeLimitedPrincipals()
    @RefuseImpersonationSessions()
    @Mutation(() => AIAgentRunResult)
    async RunAIAgent(
        @Arg('agentId') agentId: string,
        @Ctx() { userPayload, providers, dataSource }: AppContext,
        @Arg('messages') messagesJson: string,
        @Arg('sessionId') sessionId: string,
        @PubSub() pubSub: PubSubEngine,
        @Arg('data', { nullable: true }) data?: string,
        @Arg('payload', { nullable: true }) payload?: string,
        @Arg('templateData', { nullable: true }) templateData?: string,
        @Arg('lastRunId', { nullable: true }) lastRunId?: string,
        @Arg('autoPopulateLastRunPayload', { nullable: true }) autoPopulateLastRunPayload?: boolean,
        @Arg('configurationId', { nullable: true }) configurationId?: string,
        @Arg('conversationDetailId', { nullable: true }) conversationDetailId?: string,
        @Arg('createArtifacts', { nullable: true }) createArtifacts?: boolean,
        @Arg('createNotification', { nullable: true }) createNotification?: boolean,
        @Arg('sourceArtifactId', { nullable: true }) sourceArtifactId?: string,
        @Arg('sourceArtifactVersionId', { nullable: true }) sourceArtifactVersionId?: string,
        @Arg('fireAndForget', { nullable: true }) fireAndForget?: boolean,
        /** Per-request Plan Mode toggle — symmetric with RunAIAgentFromConversationDetail. */
        @Arg('planMode', { nullable: true }) planMode?: boolean,
        /** Skill IDs the user requested — symmetric with RunAIAgentFromConversationDetail. Intersected
         *  server-side with the agent's accepted skills AND the user's Run permission. */
        @Arg('requestedSkillIDs', () => [String], { nullable: true }) requestedSkillIDs?: string[],
        /** JSON `{ paused?: boolean }` — start-paused for a Flow agent that submits a graph. */
        @Arg('taskGraphDebug', { nullable: true }) taskGraphDebug?: string
    ): Promise<AIAgentRunResult> {
        AssertNotImpersonationSession(userPayload, 'RunAIAgent');
        // Check API key scope authorization for agent execution
        await this.CheckAPIKeyScopeAuthorization('agent:execute', agentId, userPayload);

        const p = GetReadWriteProvider(providers);
        // Only the system user or an API key holding the agent:trusted scope may set a run's scope and agent-type
        // params through data; for anyone else BaseAgent drops those keys (ExecuteAgentParams.TrustReservedRunData).
        const trustRunData = await IsTrustedAgentRunCaller({ UserPayload: userPayload, IsWidgetGuestRun: false, AgentID: agentId });
        if (!userPayload.apiKeyHash) {
            this.handoffEligiblePayloads.add(userPayload);
        }

        if (fireAndForget) {
            // Fire-and-forget mode: start execution in background, return immediately.
            // The client will receive the result via WebSocket PubSub completion event.
            this.executeAgentInBackground(
                p, dataSource, agentId, userPayload, messagesJson, sessionId, pubSub,
                data, payload, lastRunId, autoPopulateLastRunPayload, configurationId,
                conversationDetailId, createArtifacts || false, createNotification || false,
                sourceArtifactId, sourceArtifactVersionId, undefined /*conversationId*/, planMode, requestedSkillIDs, taskGraphDebug,
                undefined /*conversationHistoryFrom*/, trustRunData
            );

            LogStatus(`🔥 Fire-and-forget: Agent ${agentId} execution started in background for session ${sessionId}`);

            return {
                success: true,
                result: JSON.stringify({ accepted: true, fireAndForget: true })
            };
        }

        // Synchronous mode (default): wait for execution to complete
        return this.executeAIAgent(
            p,
            dataSource,
            agentId,
            userPayload,
            messagesJson,
            sessionId,
            pubSub,
            data,
            payload,
            templateData,
            lastRunId,
            autoPopulateLastRunPayload,
            configurationId,
            conversationDetailId,
            createArtifacts || false,
            createNotification || false,
            sourceArtifactId,
            sourceArtifactVersionId,
            undefined, // conversationId (not pre-resolved on this path)
            undefined, // runRef
            planMode,
            requestedSkillIDs,
            taskGraphDebug,
            undefined, // conversationHistoryFrom
            trustRunData
        );
    }

    /**
     * System user query for running AI agents with elevated privileges.
     * Requires the @RequireSystemUser decorator to ensure only system users can access.
     */
    @RequireSystemUser()
    @Query(() => AIAgentRunResult)
    async RunAIAgentSystemUser(
        @Arg('agentId') agentId: string,
        @Ctx() { userPayload, providers, dataSource }: AppContext,
        @Arg('messages') messagesJson: string,
        @Arg('sessionId') sessionId: string,
        @PubSub() pubSub: PubSubEngine,
        @Arg('data', { nullable: true }) data?: string,
        @Arg('payload', { nullable: true }) payload?: string,
        @Arg('templateData', { nullable: true }) templateData?: string,
        @Arg('lastRunId', { nullable: true }) lastRunId?: string,
        @Arg('autoPopulateLastRunPayload', { nullable: true }) autoPopulateLastRunPayload?: boolean,
        @Arg('configurationId', { nullable: true }) configurationId?: string,
        @Arg('conversationDetailId', { nullable: true }) conversationDetailId?: string,
        @Arg('createArtifacts', { nullable: true }) createArtifacts?: boolean,
        @Arg('createNotification', { nullable: true }) createNotification?: boolean,
        @Arg('sourceArtifactId', { nullable: true }) sourceArtifactId?: string,
        @Arg('sourceArtifactVersionId', { nullable: true }) sourceArtifactVersionId?: string,
        /** Per-request Plan Mode toggle — symmetric with the other run mutations. */
        @Arg('planMode', { nullable: true }) planMode?: boolean,
        /** User-requested skill IDs — symmetric with the other run mutations. */
        @Arg('requestedSkillIDs', () => [String], { nullable: true }) requestedSkillIDs?: string[]
    ): Promise<AIAgentRunResult> {
        const p = GetReadWriteProvider(providers);
        // @RequireSystemUser admits only the system user, whom the rule trusts; it is still asked, so every
        // resolver entry that takes a client's data decides the same way.
        const trustRunData = await IsTrustedAgentRunCaller({ UserPayload: userPayload, IsWidgetGuestRun: false, AgentID: agentId });
        return this.executeAIAgent(
            p,
            dataSource,
            agentId,
            userPayload,
            messagesJson,
            sessionId,
            pubSub,
            data,
            payload,
            templateData,
            lastRunId,
            autoPopulateLastRunPayload,
            configurationId,
            conversationDetailId,
            createArtifacts || false,
            createNotification || false,
            sourceArtifactId,
            sourceArtifactVersionId,
            undefined, // conversationId (not pre-resolved on this path)
            undefined, // runRef
            planMode,
            requestedSkillIDs,
            undefined, // taskGraphDebug
            undefined, // conversationHistoryFrom
            trustRunData
        );
    }

    /**
     * Create a user notification for agent completion with artifact
     * Notification includes navigation link back to the conversation
     */
    /**
     * LATENCY OPTIMIZATION (Opt #2): Now accepts conversationId directly instead of
     * conversationDetailId. Previously this method loaded a ConversationDetail entity
     * from the DB solely to extract its ConversationID field for building a URL — a
     * redundant ~50ms DB round-trip since the caller already resolved conversationId
     * when loading conversation history.
     */
    private async createCompletionNotification(
        agentRun: MJAIAgentRunEntityExtended,
        artifactInfo: { artifactId: string; versionId: string; versionNumber: number },
        conversationId: string,
        conversationDetailId: string,
        contextUser: UserInfo,
        _pubSub: PubSubEngine,
        _userPayload: UserPayload
    ): Promise<void> {
        try {
            // Get agent info for notification message
            await AIEngine.Instance.Config(false, contextUser);
            const agent = AIEngine.Instance.Agents.find(a => UUIDsEqual(a.ID, agentRun.AgentID));
            const agentName = agent?.Name || 'Agent';

            // Build conversation URL for email/SMS templates
            const baseUrl = process.env.APP_BASE_URL || 'http://localhost:4201';
            const conversationUrl = `${baseUrl}/conversations/${conversationId}?artifact=${artifactInfo.artifactId}`;

            // Craft message based on versioning
            const message = artifactInfo.versionNumber > 1
                ? `${agentName} has finished processing and created version ${artifactInfo.versionNumber}`
                : `${agentName} has finished processing and created a new artifact`;

            // Use unified notification engine (Config called to ensure loaded)
            const notificationEngine = NotificationEngine.Instance;
            await notificationEngine.Config(false, contextUser);
            const result = await notificationEngine.SendNotification({
                userId: contextUser.ID,
                typeNameOrId: 'Agent Completion',
                title: `${agentName} completed your request`,
                message: message,
                resourceConfiguration: {
                    type: 'conversation',
                    conversationId: conversationId,
                    messageId: conversationDetailId,
                    artifactId: artifactInfo.artifactId,
                    versionId: artifactInfo.versionId,
                    versionNumber: artifactInfo.versionNumber
                },
                templateData: {
                    agentName: agentName,
                    artifactTitle: artifactInfo.artifactId,
                    conversationUrl: conversationUrl,
                    versionNumber: artifactInfo.versionNumber > 1 ? artifactInfo.versionNumber : undefined
                }
            }, contextUser);

            if (result.success && result.inAppNotificationId) {
                const channels = [];
                if (result.deliveryChannels.inApp) channels.push('InApp');
                if (result.deliveryChannels.email) channels.push('Email');
                if (result.deliveryChannels.sms) channels.push('SMS');
                const channelList = channels.length > 0 ? channels.join(', ') : 'None';
                LogStatus(`📬 Notification sent via ${channelList} (ID: ${result.inAppNotificationId})`);
                // Real-time PUSH_STATUS_UPDATES fan-out to all open tabs of the recipient user
                // is emitted centrally by UserNotificationPushBridge when the MJ: User Notifications
                // entity is created — no duplicate single-tab publish needed here.
            } else if (!result.success) {
                LogError(`Notification failed: ${result.errors?.join(', ')}`);
            }

        } catch (error) {
            LogError(`Failed to create completion notification: ${(error as Error).message}`);
            // Don't throw - notification failure shouldn't fail the agent run
        }
    }

    /**
     * Discovers whether this agent's newest root run on this conversation/branch path should be
     * chained by `LastRunID` on a chat-thread reply — either because the user stopped it
     * (`reason: 'stopped'`) or because it paused on `FinalStep === 'Chat'` with one or more
     * unanswered sub-agent consultations (`reason: 'open-consult'`).
     *
     * The query spans the runs that could be the predecessor (settled, or stopped by the user)
     * and the newest decides, so a stopped or paused-consult run that a later settled run already
     * followed is not chained to again. Fail-soft: a lookup failure means no chaining, never a
     * failed turn.
     */
    private async findChainablePredecessor(
        conversationId: string,
        agentId: string,
        branchId: string | null,
        contextUser: UserInfo,
        provider: IMetadataProvider
    ): Promise<{ runId: string; reason: 'stopped' | 'open-consult' } | null> {
        try {
            // The run must have replied on this turn's branch path: a run stopped on a sibling branch is not
            // this path's history. The trunk needs no branch rows; a branch needs them to walk its ancestry.
            const branches = branchId ? await ConversationEngine.LoadBranchesFresh(conversationId, contextUser, provider) : [];
            const rv = RunView.FromMetadataProvider(provider);
            const newest = await rv.RunView<{
                ID: string;
                Status: string;
                CancellationReason: string | null;
                FinalStep: string | null;
            }>({
                EntityName: 'MJ: AI Agent Runs',
                ExtraFilter: MJAIAgentRunEntityExtended.BuildStoppedPredecessorFilter(conversationId, agentId, branchId, branches),
                OrderBy: '__mj_CreatedAt DESC',
                MaxRows: 1,
                SkipTotalRowCount: true,
                Fields: ['ID', 'Status', 'CancellationReason', 'FinalStep'],
                ResultType: 'simple',
                // The row this looks for was written by the Stop button or a Chat pause moments ago; read the database, not a cache.
                BypassCache: true,
            }, contextUser);
            const run = newest.Success ? newest.Results?.[0] : undefined;
            if (!run) {
                return null;
            }
            if (MJAIAgentRunEntityExtended.IsUserStopped(run.Status, run.CancellationReason)) {
                return { runId: run.ID, reason: 'stopped' };
            }
            if (run.FinalStep === 'Chat' && CanAgentOwnSubAgentConsults(agentId)) {
                const open = await LoadOpenSubAgentConsults(provider, run.ID, contextUser);
                if (open.length > 0) {
                    return { runId: run.ID, reason: 'open-consult' };
                }
            }
            return null;
        } catch (error) {
            LogError(`findChainablePredecessor failed; the turn runs unchained: ${error instanceof Error ? error.message : String(error)}`);
            return null;
        }
    }

    /**
     * When a continuation run completes (lastRunId was provided), sync the corresponding
     * AIAgentRequest by marking it as responded. This keeps the dashboard accurate when
     * users respond to Chat steps via the conversation UI.
     *
     * Called server-side in the resolver so the conversation UI doesn't need any changes.
     */
    private async syncFeedbackRequestFromConversation(
        lastRunId: string,
        newRunId: string,
        userMessage: string | undefined,
        contextUser: UserInfo,
        provider: IMetadataProvider
    ): Promise<void> {
        try {
            const trimmedLastRunId = typeof lastRunId === 'string' ? lastRunId.trim() : '';
            if (!IsValidUUID(trimmedLastRunId)) {
                return;
            }
            const rv = RunView.FromMetadataProvider(provider);
            const result = await rv.RunView<MJAIAgentRequestEntity>({
                EntityName: 'MJ: AI Agent Requests',
                // Not a workflow step's request (OriginatingTaskID): the graph's own run is its provenance, so a
                // follow-up message to that run is not an answer to it. A person answers a workflow step on purpose,
                // through the request itself; resumption and AgentWake skip those requests the same way.
                // Also match inline-chat responses that already persisted Status + ResponseSource='Conversation'
                // prior to emitting the follow-up message so ResumingAgentRunID still gets linked cleanly.
                ExtraFilter: `OriginatingAgentRunID='${EscapeSQLString(trimmedLastRunId)}' AND OriginatingTaskID IS NULL AND ${UNLINKED_FEEDBACK_STATUS_FILTER}`,
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'entity_object'
            }, contextUser);

            if (!result?.Success || !result.Results || result.Results.length === 0) {
                return; // No pending or unlinked conversation-answered request for this run
            }

            await this.saveFeedbackRequestSync(result.Results[0], newRunId, userMessage, contextUser);
        } catch (error) {
            // Don't let sync failure break the agent execution
            LogError(`Error syncing feedback request: ${(error as Error).message}`);
        }
    }

    /**
     * Links `ResumingAgentRunID` (and syncs status if still `Requested`) on unchained
     * `FinalStep === 'Chat'` conversation turns where `lastRunId` is intentionally unset.
     */
    private async syncFeedbackRequestForUnchainedConversationTurn(
        conversationId: string,
        agentId: string,
        branchId: string | null,
        newRunId: string,
        userMessage: string | undefined,
        contextUser: UserInfo,
        provider: IMetadataProvider
    ): Promise<void> {
        try {
            const rv = RunView.FromMetadataProvider(provider);
            const confirmedApprovalId = this.extractConfirmedApprovalRequestId(userMessage);
            if (confirmedApprovalId) {
                const byIdResult = await rv.RunView<MJAIAgentRequestEntity>({
                    EntityName: 'MJ: AI Agent Requests',
                    ExtraFilter: `ID='${EscapeSQLString(confirmedApprovalId)}' AND RequestForUserID='${EscapeSQLString(contextUser.ID)}' AND OriginatingTaskID IS NULL AND ResumingAgentRunID IS NULL AND ${UNLINKED_FEEDBACK_STATUS_FILTER}`,
                    MaxRows: 1,
                    SkipTotalRowCount: true,
                    ResultType: 'entity_object'
                }, contextUser);

                const candidateRequest = byIdResult?.Success ? byIdResult.Results?.[0] : undefined;
                if (candidateRequest && await this.isFeedbackRequestScopedToConversation(candidateRequest, conversationId, agentId, contextUser, rv)) {
                    await this.saveFeedbackRequestSync(candidateRequest, newRunId, userMessage, contextUser);
                    return;
                }
            }

            const branches = branchId ? await ConversationEngine.LoadBranchesFresh(conversationId, contextUser, provider) : [];
            const priorChatRun = await rv.RunView<{ ID: string; FinalStep: string | null }>({
                EntityName: 'MJ: AI Agent Runs',
                ExtraFilter: `${MJAIAgentRunEntityExtended.BuildStoppedPredecessorFilter(conversationId, agentId, branchId, branches)} AND ID <> '${EscapeSQLString(newRunId)}' AND FinalStep='Chat'`,
                OrderBy: '__mj_CreatedAt DESC',
                MaxRows: 1,
                SkipTotalRowCount: true,
                Fields: ['ID', 'FinalStep'],
                ResultType: 'simple',
                BypassCache: true
            }, contextUser);

            const priorRunId = priorChatRun?.Success ? priorChatRun.Results?.[0]?.ID : undefined;
            if (priorRunId && IsValidUUID(priorRunId)) {
                await this.syncFeedbackRequestFromConversation(priorRunId, newRunId, userMessage, contextUser, provider);
            }
        } catch (error) {
            LogError(`Error syncing unchained conversation feedback request: ${(error as Error).message}`);
        }
    }

    private async isFeedbackRequestScopedToConversation(
        request: MJAIAgentRequestEntity,
        conversationId: string,
        agentId: string,
        contextUser: UserInfo,
        rv: RunView
    ): Promise<boolean> {
        if (request.OriginatingAgentRunID) {
            const runCheck = await rv.RunView<{ ID: string }>({
                EntityName: 'MJ: AI Agent Runs',
                ExtraFilter: `ID='${EscapeSQLString(request.OriginatingAgentRunID)}' AND ConversationID='${EscapeSQLString(conversationId)}'`,
                MaxRows: 1,
                SkipTotalRowCount: true,
                Fields: ['ID'],
                ResultType: 'simple',
                BypassCache: true
            }, contextUser);
            return Boolean(runCheck?.Success && runCheck.Results && runCheck.Results.length > 0);
        }
        return Boolean(request.AgentID && UUIDsEqual(request.AgentID, agentId));
    }

    private extractConfirmedApprovalRequestId(userMessage: string | undefined): string | null {
        if (!userMessage || typeof userMessage !== 'string' || !ConversationUtility.ContainsFormResponse(userMessage)) {
            return null;
        }
        const tokens = ConversationUtility.ParseSpecialContent(userMessage);
        for (const token of tokens) {
            if (token.mode === 'form' && typeof token.content === 'object' && token.content !== null) {
                const formContent = token.content as FormResponseContent;
                const candidate = formContent.approval?.ConfirmedApprovalRequestID;
                if (typeof candidate === 'string' && IsValidUUID(candidate.trim())) {
                    return candidate.trim();
                }
            }
        }
        return null;
    }

    private async saveFeedbackRequestSync(
        request: MJAIAgentRequestEntity,
        newRunId: string,
        userMessage: string | undefined,
        contextUser: UserInfo
    ): Promise<void> {
        if (request.Status === 'Requested') {
            request.Status = 'Responded';
            request.RespondedAt = new Date();
            request.ResponseByUserID = contextUser.ID;
            request.ResponseSource = 'Conversation';
            if (typeof userMessage === 'string' && userMessage) {
                request.Response = userMessage;
            }
        }
        request.ResumingAgentRunID = newRunId;

        // The user's own reply, made through this request: saved as their client request, so the server
        // records them as the responder (`MJAIAgentRequestEntityServer`), as it does for a CRUD save.
        const saved = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => request.Save());
        if (saved) {
            LogStatus(`📋 Synced feedback request ${request.ID} → ${request.Status} (via conversation)`);
        } else {
            LogError(`Failed to save feedback request sync for ${request.ID}`);
        }
    }

    /**
     * Sends a notification when an agent creates a feedback request (Chat step).
     * Called after execution completes if the result contains a feedbackRequestId.
     */
    private async sendFeedbackRequestNotification(
        result: ExecuteAgentResult,
        contextUser: UserInfo,
        _pubSub: PubSubEngine,
        _userPayload: UserPayload
    ): Promise<void> {
        if (!result.feedbackRequestId) {
            return;
        }

        try {
            // Get agent name
            await AIEngine.Instance.Config(false, contextUser);
            const agent = AIEngine.Instance.Agents.find(a => UUIDsEqual(a.ID, result.agentRun?.AgentID));
            const agentName = agent?.Name || 'Agent';

            // Truncate message for notification
            const message = result.agentRun?.Message || 'Agent needs your input';
            const truncatedMessage = message.length > 200 ? message.substring(0, 197) + '...' : message;

            const notificationEngine = NotificationEngine.Instance;
            await notificationEngine.Config(false, contextUser);
            const notifResult = await notificationEngine.SendNotification({
                userId: contextUser.ID,
                typeNameOrId: 'Agent Feedback Request',
                title: `${agentName} needs your input`,
                message: truncatedMessage,
                resourceConfiguration: {
                    type: 'agent-request',
                    requestId: result.feedbackRequestId
                }
            }, contextUser);

            if (notifResult.success && notifResult.inAppNotificationId) {
                LogStatus(`📬 Feedback request notification sent (ID: ${notifResult.inAppNotificationId})`);
                // Real-time PUSH_STATUS_UPDATES fan-out to all open tabs of the recipient user
                // is emitted centrally by UserNotificationPushBridge on notification creation.
            } else if (!notifResult.success) {
                LogError(`Feedback request notification failed: ${notifResult.errors?.join(', ')}`);
            }
        } catch (error) {
            LogError(`Error sending feedback request notification: ${(error as Error).message}`);
        }
    }

    /**
     * Runs an agent's turn in a conversation: the server loads the history (attachments included, so the client never
     * sends them), creates the agent's reply row, and runs the agent into it.
     *
     * Only the server writes agent replies (A19). The reply row (`Role` `AI`, In-Progress, its `ParentID` the user's
     * message) is created here, as the person asking, before the run starts. In fire-and-forget mode the
     * acknowledgement names it, `{ accepted, fireAndForget, conversationDetailId, createdAt }`, and is returned before
     * the run publishes anything; every progress, streaming and completion message carries the same
     * `conversationDetailId`. In synchronous mode the result's `agentRun.ConversationDetailID` names it.
     *
     * Threading, both optional: `replyParentId` puts the reply under another message of the same conversation the
     * caller can read (MJ's chat threads a delegate's reply under the manager's); `announcedByAgentId` has the server
     * first post that agent's fixed line "Continuing with **{agent}** for refinement..." and thread the reply under
     * it, and the acknowledgement then also carries `announcementDetailId`.
     *
     * @param userMessageId - The person's message this turn answers, already saved.
     * @param agentId - The agent to execute
     * @param maxHistoryMessages - Maximum number of history messages to include (default: 20)
     */
    @RefuseImpersonationSessions()
    @Mutation(() => AIAgentRunResult)
    async RunAIAgentFromConversationDetail(
        @Arg('userMessageId') userMessageId: string,
        @Arg('agentId') agentId: string,
        @Ctx() { userPayload, providers, dataSource }: AppContext,
        @Arg('sessionId') sessionId: string,
        @PubSub() pubSub: PubSubEngine,
        @Arg('maxHistoryMessages', () => Int, { nullable: true }) maxHistoryMessages?: number,
        @Arg('data', { nullable: true }) data?: string,
        @Arg('payload', { nullable: true }) payload?: string,
        @Arg('lastRunId', { nullable: true }) lastRunId?: string,
        @Arg('autoPopulateLastRunPayload', { nullable: true }) autoPopulateLastRunPayload?: boolean,
        @Arg('configurationId', { nullable: true }) configurationId?: string,
        @Arg('createArtifacts', { nullable: true }) createArtifacts?: boolean,
        @Arg('createNotification', { nullable: true }) createNotification?: boolean,
        @Arg('sourceArtifactId', { nullable: true }) sourceArtifactId?: string,
        @Arg('sourceArtifactVersionId', { nullable: true }) sourceArtifactVersionId?: string,
        @Arg('fireAndForget', { nullable: true }) fireAndForget?: boolean,
        @Arg('planMode', { nullable: true }) planMode?: boolean,
        @Arg('requestedSkillIDs', () => [String], { nullable: true }) requestedSkillIDs?: string[],
        /** History floor: an ISO-8601 timestamp, the first moment of the conversation this run may
         *  read. The history is loaded from there and no summary of earlier messages is used, and the
         *  run's own conversation reads honour it too. Omitted (clients send it only when set, so an
         *  older client never does), the run reads the whole conversation as before. An unreadable
         *  value fails the request rather than being dropped. */
        @Arg('agentHistoryFrom', { nullable: true }) agentHistoryFrom?: string,
        /** The message the reply threads under, when not the user's message: one in the same conversation the
         *  caller can read. */
        @Arg('replyParentId', { nullable: true }) replyParentId?: string,
        /** An active agent (MJ's chat passes its conversation manager) whose fixed line "Continuing with
         *  **{agent}** for refinement..." the server posts before the reply, which then threads under it. */
        @Arg('announcedByAgentId', { nullable: true }) announcedByAgentId?: string,
        /** The fork the reply and history run on, when the turn forks from `userMessageId` (such as Regenerate).
         *  Checked to be a branch of the conversation whose path holds `userMessageId`. */
        @Arg('replyBranchId', { nullable: true }) replyBranchId?: string
    ): Promise<AIAgentRunResult> {
        AssertNotImpersonationSession(userPayload, 'RunAIAgentFromConversationDetail');
        const p = GetReadWriteProvider(providers);
        const currentUser = this.GetUserFromPayload(userPayload);

        if (!currentUser) {
            return {
                success: false,
                errorMessage: 'Unable to determine current user',
                result: JSON.stringify({ success: false, errorMessage: 'Unable to determine current user' })
            };
        }

        // PUBLIC WEB-WIDGET PRIVILEGED DISPATCH (public-web-widget.md Phase 0): when the request is a
        // widget guest, the agent runs under a TRUSTED SERVER PRINCIPAL and the agent id is taken
        // AUTHORITATIVELY from the widget instance (never the client-supplied arg) — so a guest needs
        // no grants to WRITE the AI run entities and cannot run an arbitrary agent under elevation.
        // Conversation OWNERSHIP is still enforced under the guest principal below: the guest loads its
        // own ConversationDetail through its role's RLS filters, and startConversationTurn then checks
        // the conversation's scope stamp against the visitor (MJ#6032), so a detail id from another
        // visitor's session is refused before any elevated work happens. The reply row is written
        // as the guest too, never as the elevated principal, which owns no guest's conversation.
        const widgetElevation = await ResolveWidgetGuestRunContext(userPayload, p);
        // Every OTHER scope-limited session (resource-scoped magic links, anonymous guests without a
        // resolvable widget) is refused: its RLS scope does not bound which agent runs or what the
        // agent does, so only the pinned-agent widget path above may dispatch for a guest. The refusal
        // returns this resolver's own { success: false } shape rather than throwing the decorator's
        // AuthorizationError, so a refused guest sees the same result as any other failed run.
        if (!widgetElevation && IsScopeLimitedPrincipal(currentUser) && !userPayload.isSystemUser) {
            const errorMessage = 'RunAIAgentFromConversationDetail is not available to scope-limited sessions';
            LogStatus(`[Auth] Refused RunAIAgentFromConversationDetail for a scope-limited session (user ${currentUser.ID}).`);
            return { success: false, errorMessage, result: JSON.stringify({ success: false, errorMessage }) };
        }
        const effectiveAgentId = widgetElevation ? widgetElevation.PinnedAgentId : agentId;
        // Check API key scope authorization for agent execution against the resolved agent id.
        await this.CheckAPIKeyScopeAuthorization('agent:execute', effectiveAgentId, userPayload);
        // A widget guest has one pinned agent and never posts a continuation announcement as another agent;
        // an API-key caller must hold agent:execute for the announcing agent as well as the running agent.
        const effectiveAnnouncedByAgentId = widgetElevation ? undefined : announcedByAgentId;
        if (effectiveAnnouncedByAgentId) {
            await this.CheckAPIKeyScopeAuthorization('agent:execute', effectiveAnnouncedByAgentId, userPayload);
        }
        const effectiveUserPayload = widgetElevation ? ElevateUserPayload(userPayload, widgetElevation.ElevatedUser) : userPayload;
        // Only the system user or an API key holding the agent:trusted scope may set a run's scope and agent-type
        // params through data (ExecuteAgentParams.TrustReservedRunData). Judged on the caller's own payload: a widget
        // guest runs under an elevated server principal but is never trusted.
        const trustRunData = await IsTrustedAgentRunCaller({
            UserPayload: userPayload, IsWidgetGuestRun: widgetElevation !== null, AgentID: agentId,
        });
        if (!userPayload.apiKeyHash && !widgetElevation) {
            this.handoffEligiblePayloads.add(effectiveUserPayload);
        }

        try {
            // Parsed before anything loads: a floor the caller asked for must never be dropped.
            const historyFrom = parseAgentHistoryFrom(agentHistoryFrom);
            const turn = await this.startConversationTurn(p, currentUser, {
                UserMessageId: userMessageId,
                AgentId: effectiveAgentId,
                MaxHistoryMessages: maxHistoryMessages || 20,
                HistoryFrom: historyFrom,
                ReplyParentId: replyParentId,
                AnnouncedByAgentId: effectiveAnnouncedByAgentId,
                ReplyBranchId: replyBranchId
            });
            const reply = turn.Reply;
            // The turn's branch (the message's own branch, or a validated fork whose path holds the message)
            // decides which path the run reads.
            const branchId = turn.BranchId;

            // A turn that follows a run the user STOPPED or a run paused on FinalStep === 'Chat'
            // with an open sub-agent consult continues that run rather than starting over: chain it
            // by LastRunID (the chat client never sends one) and, when the caller supplied no
            // payload, roll the prior run's FinalPayload into this run's start.
            const isSideQuestion = Boolean(turn.SideQuestionContext?.ReadOnlyMode);
            let effectiveLastRunId = isSideQuestion ? undefined : lastRunId;
            let effectiveAutoPopulate = isSideQuestion ? false : autoPopulateLastRunPayload;
            if (!isSideQuestion && !effectiveLastRunId) {
                const chainable = await this.findChainablePredecessor(turn.ConversationId, effectiveAgentId, branchId, currentUser, p);
                if (chainable) {
                    effectiveLastRunId = chainable.runId;
                    if (effectiveAutoPopulate === undefined && payload == null) {
                        effectiveAutoPopulate = true;
                    }
                    if (chainable.reason === 'stopped') {
                        LogStatus(`↩️ Continuing from user-stopped run ${chainable.runId} (chained by LastRunID)`);
                    } else {
                        LogStatus(`Resuming open sub-agent consult(s) from run ${chainable.runId} (chained by LastRunID)`);
                    }
                }
            }

            const effectiveCreateArtifacts = isSideQuestion ? false : (createArtifacts || false);
            const effectiveCreateNotification = isSideQuestion ? false : (createNotification || false);
            const sideQuestionTrailingArgs: [followHandoffs?: boolean, sideQuestionContext?: SideQuestionExecutionContext] =
                isSideQuestion ? [false, turn.SideQuestionContext] : [];

            if (fireAndForget) {
                // Fire-and-forget mode: start execution in background, return immediately.
                // The client will receive the result via WebSocket PubSub completion event.
                this.executeAgentInBackground(
                    p, dataSource, effectiveAgentId, effectiveUserPayload, turn.MessagesJson, sessionId, pubSub,
                    data, payload, effectiveLastRunId, effectiveAutoPopulate, configurationId,
                    reply.ID, effectiveCreateArtifacts, effectiveCreateNotification,
                    sourceArtifactId, sourceArtifactVersionId, turn.ConversationId, planMode, requestedSkillIDs,
                    undefined, // taskGraphDebug
                    historyFrom,
                    trustRunData,
                    branchId,
                    reply,
                    ...sideQuestionTrailingArgs
                );

                LogStatus(`🔥 Fire-and-forget: Agent ${effectiveAgentId} execution started in background for session ${sessionId}`);

                return {
                    success: true,
                    result: JSON.stringify({
                        accepted: true,
                        fireAndForget: true,
                        conversationDetailId: reply.ID,
                        createdAt: reply.__mj_CreatedAt,
                        ...(turn.Announcement ? { announcementDetailId: turn.Announcement.ID } : {})
                    })
                };
            }

            // Synchronous mode (default): wait for execution to complete
            return this.executeAIAgent(
                p,
                dataSource,
                effectiveAgentId,
                effectiveUserPayload,
                turn.MessagesJson,
                sessionId,
                pubSub,
                data,
                payload,
                undefined, // templateData
                effectiveLastRunId,
                effectiveAutoPopulate,
                configurationId,
                reply.ID,
                effectiveCreateArtifacts,
                effectiveCreateNotification,
                sourceArtifactId,
                sourceArtifactVersionId,
                turn.ConversationId, // LATENCY OPT #2: pass pre-resolved conversationId
                undefined, // runRef
                planMode,
                requestedSkillIDs,
                undefined, // taskGraphDebug
                historyFrom,
                trustRunData,
                branchId,
                reply,
                ...sideQuestionTrailingArgs
            );
        } catch (error) {
            const errorMessage = (error as Error).message || 'Unknown error loading conversation history';
            LogError(`RunAIAgentFromConversationDetail failed: ${errorMessage}`, undefined, error);
            return {
                success: false,
                errorMessage,
                result: JSON.stringify({ success: false, errorMessage })
            };
        }
    }

    /**
     * Everything a conversation turn needs before its agent runs: the user's message (read as the caller, so a
     * message they can't see is "not found", and for an anonymous visitor also checked against the conversation's
     * scope stamp), the conversation history, the optional announcement line, and the reply
     * row, created last so the history never holds the empty reply. Every row is written as `user`, the person asking,
     * and marked as server-authored by {@link AgentRunner.CreateAgentReplyDetail}.
     */
    private async startConversationTurn(
        p: DatabaseProviderBase,
        user: UserInfo,
        request: ConversationTurnRequest
    ): Promise<{
        ConversationId: string;
        BranchId: string | null;
        MessagesJson: string;
        Reply: MJConversationDetailEntityExtended;
        Announcement?: MJConversationDetailEntityExtended;
        SideQuestionContext?: SideQuestionExecutionContext;
    }> {
        // LATENCY OPTIMIZATION (Opt #2 + #3): the user's message is loaded once here for its conversation and
        // branch, which are threaded through the call chain rather than reloaded downstream.
        const placement = await this.loadPlacementOf(p, user, request.UserMessageId);
        const conversationId = placement.ConversationId;
        // Loading the message as the caller is the whole ownership check for a named user. It is not for an
        // anonymous visitor: every visitor is the one shared Anonymous user, so under a guest role whose row
        // filters key on UserID another visitor's message loads fine (MJ#6032). The conversation's scope stamp
        // decides instead, exactly as it does for the realtime gates — and before any row is written.
        const [access, parentLink] = await Promise.all([
            AuthorizeConversationTurn(conversationId, user, p),
            this.resolveConversationParentLink(p, user, conversationId),
        ]);
        if (!access.Allowed) {
            LogError(`RunAIAgentFromConversationDetail: anonymous visitor ${user.AnonymousVisitorID ?? '(no visitor id)'} refused a turn in conversation ${conversationId} (${access.Reason})`);
            throw new Error('Not authorized: you do not own this conversation');
        }
        const branchId = request.ReplyBranchId
            ? await this.validateReplyBranch(p, user, conversationId, placement, request.ReplyBranchId)
            : placement.BranchId;
        const parentId = request.ReplyParentId
            ? await this.validateReplyParent(p, user, request.ReplyParentId, conversationId)
            : request.UserMessageId;

        let sideQuestionContext: SideQuestionExecutionContext | undefined;
        let messages: ChatMessage[];

        if (parentLink.IsSideQuestion && parentLink.ParentID) {
            const parentReadDecision = await UserMayReadConversation(p, user, parentLink.ParentID);
            if (!parentReadDecision.Loaded || !parentReadDecision.Allowed) {
                throw new Error(parentReadDecision.Reason ?? 'Not authorized to read the parent conversation');
            }
            const parentBranchId = parentLink.ParentBranchID ?? null;
            const [combinedMessages, snapshot] = await Promise.all([
                this.loadSideQuestionCombinedHistory(
                    parentLink.ParentID,
                    parentBranchId,
                    conversationId,
                    user,
                    request.MaxHistoryMessages,
                    p,
                    request.HistoryFrom
                ),
                ActiveAgentRunSnapshotService.Instance.CaptureSnapshot({
                    ParentConversationID: parentLink.ParentID,
                    ParentBranchID: parentBranchId,
                    ContextUser: user,
                    Provider: p,
                }),
            ]);
            messages = combinedMessages;
            sideQuestionContext = {
                ParentConversationID: parentLink.ParentID,
                ParentBranchID: parentBranchId,
                ReadOnlyMode: true,
                ActiveRunsSnapshot: snapshot,
            };
        } else {
            messages = await this.loadConversationHistoryWithAttachments(conversationId, user, request.MaxHistoryMessages, p, undefined, request.HistoryFrom, branchId);
        }

        const runner = new AgentRunner(p);
        const announcement = !sideQuestionContext && request.AnnouncedByAgentId
            ? await this.postContinuationAnnouncement(runner, user, conversationId, branchId, parentId, request.AnnouncedByAgentId, request.AgentId)
            : undefined;
        const reply = await runner.CreateAgentReplyDetail({
            conversationId,
            branchId,
            agentId: request.AgentId,
            contextUser: user,
            parentId: announcement?.ID ?? parentId,
            provider: p
        });
        return {
            ConversationId: conversationId,
            BranchId: branchId,
            MessagesJson: JSON.stringify(messages),
            Reply: reply,
            Announcement: announcement,
            ...(sideQuestionContext ? { SideQuestionContext: sideQuestionContext } : {}),
        };
    }

    /**
     * Resolves side-question `(ParentID, ParentBranchID, IsSideQuestion)` metadata for a conversation
     * via the process-local cache or a lightweight `simple` projection (`0ms` on repeat turns, no
     * `BaseEntity` allocation). Only conversations with `TypeID = SIDE_QUESTION` enter side-question
     * read-only mode, preserving normal execution for generic `ParentID` child conversations.
     */
    private async resolveConversationParentLink(
        p: DatabaseProviderBase,
        user: UserInfo,
        conversationId: string
    ): Promise<ConversationParentLink> {
        if ('RunView' in p && typeof p.RunView === 'function') {
            const cacheKey = parentLinkCacheKey(p, conversationId);
            const cached = CONVERSATION_PARENT_LINK_CACHE.Get(cacheKey);
            if (cached) {
                return cached;
            }
            const res = await RunView.FromMetadataProvider(p).RunView<{ ID: string; ParentID?: string | null; ParentBranchID?: string | null; TypeID?: string | null }>(
                {
                    EntityName: 'MJ: Conversations',
                    ExtraFilter: `ID='${EscapeSQLString(conversationId)}'`,
                    Fields: ['ID', 'ParentID', 'ParentBranchID', 'TypeID'],
                    MaxRows: 1,
                    SkipTotalRowCount: true,
                    ResultType: 'simple',
                },
                user
            );
            if (res.Success && res.Results && res.Results.length > 0) {
                const row = res.Results[0];
                const isSideQuestion = Boolean(row.ParentID && isSideQuestionConversationType(p, row.TypeID));
                const link: ConversationParentLink = {
                    ParentID: isSideQuestion ? (row.ParentID ?? null) : null,
                    ParentBranchID: isSideQuestion ? (row.ParentBranchID ?? null) : null,
                    IsSideQuestion: isSideQuestion,
                };
                CONVERSATION_PARENT_LINK_CACHE.Set(cacheKey, link);
                return link;
            }
            return { ParentID: null, ParentBranchID: null, IsSideQuestion: false };
        }

        if (typeof p.GetEntityObject === 'function') {
            const conv = await p.GetEntityObject<MJConversationEntity>('MJ: Conversations', user);
            if (await conv.Load(conversationId)) {
                const isSideQuestion = Boolean(conv.ParentID && isSideQuestionConversationType(p, conv.TypeID));
                return {
                    ParentID: isSideQuestion ? (conv.ParentID ?? null) : null,
                    ParentBranchID: isSideQuestion ? (conv.ParentBranchID ?? null) : null,
                    IsSideQuestion: isSideQuestion,
                };
            }
        }
        return { ParentID: null, ParentBranchID: null, IsSideQuestion: false };
    }

    /** The conversation, branch (null is Main) and sequence of a message, read as `user`; throws when they can't read it. */
    private async loadPlacementOf(
        p: DatabaseProviderBase,
        user: UserInfo,
        messageId: string
    ): Promise<{ ConversationId: string; BranchId: string | null; Sequence: number }> {
        const message = await p.GetEntityObject<MJConversationDetailEntity>('MJ: Conversation Details', user);
        if (!await message.Load(messageId)) {
            throw new Error(`Conversation detail ${messageId} not found`);
        }
        return { ConversationId: message.ConversationID, BranchId: message.BranchID ?? null, Sequence: message.Sequence ?? -1 };
    }

    /**
     * When a turn forks from an earlier message (such as Regenerate), the reply and history run on the fork while the
     * user's message stays on the branch it was written on. Checks that `replyBranchId` is a branch of the turn's
     * conversation whose path holds the user's message (`IsRowOnBranchPath` rather than exact `ForkFromSequence`
     * equality is deliberate: `ConversationEngine.ForkPointFrom` sets `ForkFromSequence = message.Sequence` and the
     * fork belongs to this conversation); returns `replyBranchId`, or throws before any row is created.
     */
    private async validateReplyBranch(
        p: DatabaseProviderBase,
        user: UserInfo,
        conversationId: string,
        userMessage: { BranchId: string | null; Sequence: number },
        replyBranchId: string
    ): Promise<string> {
        if (UUIDsEqual(replyBranchId, userMessage.BranchId)) {
            return replyBranchId;
        }
        if (userMessage.Sequence < 0) {
            throw new Error(`Conversation detail is not on branch ${replyBranchId}'s path, so the reply cannot be written on that branch`);
        }
        const branches = await ConversationEngine.LoadBranchesFresh(conversationId, user, p);
        const chain = ConversationEngine.BuildBranchChain(branches, replyBranchId);
        if (!ConversationEngine.IsRowOnBranchPath({ BranchID: userMessage.BranchId, Sequence: userMessage.Sequence }, chain)) {
            throw new Error(`Conversation detail is not on branch ${replyBranchId}'s path, so the reply cannot be written on that branch`);
        }
        return replyBranchId;
    }

    /**
     * A reply's parent is part of what the reply says, so the server sets it, from a checked input: a message the
     * caller can read, in the turn's own conversation. Returns its ID; throws otherwise.
     */
    private async validateReplyParent(p: DatabaseProviderBase, user: UserInfo, parentId: string, conversationId: string): Promise<string> {
        const { ConversationId: parentConversationId } = await this.loadPlacementOf(p, user, parentId);
        if (!UUIDsEqual(parentConversationId, conversationId)) {
            throw new Error(`Conversation detail ${parentId} is not in this turn's conversation, so the reply cannot thread under it`);
        }
        return parentId;
    }

    /**
     * Posts the announcing agent's line, "Continuing with **{agent}** for refinement...", as a completed reply of the
     * announcing agent. Its text is fixed and names the agent from metadata, so a caller chooses only whether it is
     * posted and by which active agent, never what it says.
     */
    private async postContinuationAnnouncement(
        runner: AgentRunner,
        user: UserInfo,
        conversationId: string,
        branchId: string | null,
        parentId: string,
        announcerId: string,
        agentId: string
    ): Promise<MJConversationDetailEntityExtended> {
        await AIEngine.Instance.Config(false, user);
        const announcer = AIEngine.Instance.GetAgentByID(announcerId);
        if (!announcer || announcer.Status !== 'Active') {
            throw new Error(`Agent ${announcerId} cannot announce the turn: it is not an active agent`);
        }
        const agentName = AIEngine.Instance.GetAgentByID(agentId)?.Name ?? 'the agent';
        return runner.CreateAgentReplyDetail({
            conversationId,
            branchId,
            agentId: announcer.ID,
            contextUser: user,
            parentId,
            message: ContinuationAnnouncementText(agentName),
            status: 'Complete'
        });
    }

    /**
     * Respond to a pending AIAgentRequest from the dashboard or API.
     * Updates the request record with the response and optionally spawns a
     * new agent run to resume execution with the human's input.
     */
    @RefuseScopeLimitedPrincipals()
    @RefuseImpersonationSessions()
    @Mutation(() => AIAgentRunResult)
    async RespondToAgentRequest(
        @Arg('requestId') requestId: string,
        @Arg('status') status: string,
        @Ctx() { userPayload, providers, dataSource }: AppContext,
        @Arg('response', { nullable: true }) response?: string,
        @Arg('responseData', { nullable: true }) responseData?: string,
        @Arg('resumeAgent', { nullable: true }) resumeAgent?: boolean
    ): Promise<AIAgentRunResult> {
        AssertNotImpersonationSession(userPayload, 'RespondToAgentRequest');
        const startTime = Date.now();
        try {
            const currentUser = this.GetUserFromPayload(userPayload);
            if (!currentUser) {
                throw new Error('Unable to determine current user');
            }

            const p = GetReadWriteProvider(providers);
            const request = await p.GetEntityObject<MJAIAgentRequestEntity>(
                'MJ: AI Agent Requests',
                currentUser
            );
            if (!(await request.Load(requestId))) {
                throw new Error(`Agent request ${requestId} not found`);
            }

            if (request.Status !== 'Requested') {
                throw new Error(`Request ${requestId} is already ${request.Status}, cannot respond`);
            }

            // Validate status
            const validStatuses = ['Approved', 'Rejected', 'Responded'];
            if (!validStatuses.includes(status)) {
                throw new Error(`Invalid status "${status}". Must be one of: ${validStatuses.join(', ')}`);
            }

            // Update the request
            request.Status = status as 'Approved' | 'Rejected' | 'Responded';
            request.Response = response || null;
            request.ResponseData = responseData || null;
            request.RespondedAt = new Date();
            request.ResponseByUserID = currentUser.ID;

            // The caller's own answer, made through this mutation: saved as their client request, so the
            // server records them as the responder (`MJAIAgentRequestEntityServer`), as it does for a CRUD save.
            const saved = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => request.Save());
            if (!saved) {
                throw new Error(`Failed to save response for request ${requestId}`);
            }

            LogStatus(`📋 Agent request ${requestId} → ${status} by ${currentUser.Email || currentUser.ID}`);

            const executionTime = Date.now() - startTime;
            return {
                success: true,
                executionTimeMs: executionTime,
                result: JSON.stringify({
                    success: true,
                    requestId: requestId,
                    status: status,
                    resumed: false
                })
            };
        } catch (error) {
            const executionTime = Date.now() - startTime;
            const errorMessage = (error as Error).message || 'Unknown error';
            LogError(`RespondToAgentRequest failed: ${errorMessage}`, undefined, error);
            return {
                success: false,
                errorMessage,
                executionTimeMs: executionTime,
                result: JSON.stringify({ success: false, errorMessage })
            };
        }
    }

    /**
     * Reassign an agent request to a different user.
     * Updates RequestForUserID and sends a notification to the new assignee.
     */
    @RefuseScopeLimitedPrincipals()
    @RefuseImpersonationSessions()
    @Mutation(() => AIAgentRunResult)
    async ReassignAgentRequest(
        @Arg('requestId') requestId: string,
        @Arg('newUserID') newUserID: string,
        @Ctx() { userPayload, providers }: AppContext,
        @Arg('note', { nullable: true }) note?: string
    ): Promise<AIAgentRunResult> {
        AssertNotImpersonationSession(userPayload, 'ReassignAgentRequest');
        const startTime = Date.now();
        try {
            const currentUser = this.GetUserFromPayload(userPayload);
            if (!currentUser) {
                throw new Error('Unable to determine current user');
            }

            const p = GetReadWriteProvider(providers);
            const request = await p.GetEntityObject<MJAIAgentRequestEntity>(
                'MJ: AI Agent Requests',
                currentUser
            );
            if (!(await request.Load(requestId))) {
                throw new Error(`Agent request ${requestId} not found`);
            }

            if (request.Status !== 'Requested') {
                throw new Error(`Request ${requestId} is ${request.Status} and cannot be reassigned`);
            }

            if (!request.CheckPermissions(EntityPermissionType.Update, false)) {
                throw new Error(`User does not have permission to update agent request ${requestId}`);
            }

            const previousUserID = request.RequestForUserID;
            request.RequestForUserID = newUserID;

            // Append reassignment note to Comments
            if (note || previousUserID) {
                const timestamp = new Date().toISOString();
                const reassignEntry = `[${timestamp} by ${currentUser.Email || currentUser.ID}] Reassigned from ${previousUserID || '(unassigned)'} to ${newUserID}${note ? ` — "${note}"` : ''}`;
                request.Comments = request.Comments
                    ? `${request.Comments}\n${reassignEntry}`
                    : reassignEntry;
            }

            // Validate ownership, Canon governance frozen-field rules, and workflow-request invariants
            // strictly as the caller (`currentUser`) before persisting under System user. Native DB RLS
            // (`UI: Own AI Agent Requests` UPDATE block predicate) and `trgAIAgentRequest_ImmutableOwnership`
            // intentionally block arbitrary client updates from mutating `RequestForUserID`; only this
            // explicit server mutation may persist an authorized reassignment after caller validation.
            const validation = ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => request.Validate());
            if (!validation.Success) {
                const validationMsg = validation.Errors?.[0]?.Message || `Validation failed when reassigning request ${requestId}`;
                throw new Error(validationMsg);
            }

            const systemUser = typeof UserCache.Instance?.GetSystemUser === 'function'
                ? UserCache.Instance.GetSystemUser()
                : undefined;

            let saved: boolean;
            if (systemUser && !UUIDsEqual(systemUser.ID, currentUser.ID)) {
                const systemRequest = await p.GetEntityObject<MJAIAgentRequestEntity>(
                    'MJ: AI Agent Requests',
                    systemUser
                );
                if (!(await systemRequest.Load(requestId))) {
                    throw new Error(`Agent request ${requestId} not found`);
                }
                const samePreviousOwner =
                    (systemRequest.RequestForUserID == null && previousUserID == null) ||
                    (systemRequest.RequestForUserID != null && previousUserID != null && UUIDsEqual(systemRequest.RequestForUserID, previousUserID));
                if (systemRequest.Status !== 'Requested' || !samePreviousOwner) {
                    throw new Error(`Request ${requestId} changed concurrently and cannot be reassigned`);
                }
                systemRequest.RequestForUserID = newUserID;
                systemRequest.Comments = request.Comments;
                saved = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => systemRequest.Save());
            } else {
                // Caller is already System (or System user unavailable in test harness)
                saved = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => request.Save());
            }
            if (!saved) {
                throw new Error(`Failed to save reassignment for request ${requestId}`);
            }

            // Send notification to new assignee
            try {
                await AIEngine.Instance.Config(false, currentUser);
                const agent = AIEngine.Instance.Agents.find(a => UUIDsEqual(a.ID, request.AgentID));
                const agentName = agent?.Name || 'Agent';
                const truncatedRequest = request.Request.length > 200
                    ? request.Request.substring(0, 197) + '...'
                    : request.Request;

                const notificationEngine = NotificationEngine.Instance;
                await notificationEngine.Config(false, currentUser);
                await notificationEngine.SendNotification({
                    userId: newUserID,
                    typeNameOrId: 'Agent Feedback Request',
                    title: `${agentName} request assigned to you`,
                    message: truncatedRequest,
                    resourceConfiguration: {
                        type: 'agent-request',
                        requestId: requestId
                    }
                }, currentUser);
            } catch (notifError) {
                LogError(`Failed to send reassignment notification: ${(notifError as Error).message}`);
            }

            LogStatus(`📋 Agent request ${requestId} reassigned to ${newUserID}`);

            const executionTime = Date.now() - startTime;
            return {
                success: true,
                executionTimeMs: executionTime,
                result: JSON.stringify({
                    success: true,
                    requestId,
                    newUserID,
                    reassigned: true
                })
            };
        } catch (error) {
            const executionTime = Date.now() - startTime;
            const errorMessage = (error as Error).message || 'Unknown error';
            LogError(`ReassignAgentRequest failed: ${errorMessage}`, undefined, error);
            return {
                success: false,
                errorMessage,
                executionTimeMs: executionTime,
                result: JSON.stringify({ success: false, errorMessage })
            };
        }
    }

    /**
     * Execute agent in background (fire-and-forget).
     * The client learns the outcome only from the run's completion status message (executeAIAgent publishes it,
     * failure included), since the HTTP response has already been sent. A liveness pulse runs until the run ends.
     */
    private executeAgentInBackground(
        p: DatabaseProviderBase,
        dataSource: unknown,
        agentId: string,
        userPayload: UserPayload,
        messagesJson: string,
        sessionId: string,
        pubSub: PubSubEngine,
        data?: string,
        payload?: string,
        lastRunId?: string,
        autoPopulateLastRunPayload?: boolean,
        configurationId?: string,
        conversationDetailId?: string,
        createArtifacts: boolean = false,
        createNotification: boolean = false,
        sourceArtifactId?: string,
        sourceArtifactVersionId?: string,
        /** LATENCY OPT #2: Pre-resolved conversationId avoids redundant DB load in AgentRunner */
        conversationId?: string,
        /** Per-request Plan Mode toggle — threaded through to ExecuteAgentParams.planMode. */
        planMode?: boolean,
        /** Skill IDs the user requested — threaded through to ExecuteAgentParams.requestedSkillIDs. */
        requestedSkillIDs?: string[],
        taskGraphDebug?: string,
        /** History floor — threaded through to ExecuteAgentParams.ConversationHistoryFrom. */
        conversationHistoryFrom?: Date,
        /** ExecuteAgentParams.TrustReservedRunData — see executeAIAgent. */
        trustReservedRunData: boolean = false,
        /** The conversation branch of the run — threaded through to ExecuteAgentParams.ConversationBranchID. */
        conversationBranchId?: string | null,
        /** The reply row this request created for the run — see executeAIAgent. */
        replyDetail?: MJConversationDetailEntityExtended,
        /** Optional explicit handoff override passed through to executeAIAgent. */
        followHandoffs?: boolean,
        /** Side-question isolation & live snapshot context passed through to executeAIAgent. */
        sideQuestionContext?: SideQuestionExecutionContext
    ): void {
        // Ref the liveness pulse reads to enrich heartbeats once the run is created.
        const runRef: { current: MJAIAgentRunEntityExtended | null } = { current: null };
        const pulse = StartLivenessPulse({
            pubSub,
            sessionId,
            ownerUserId: StatusUpdateOwnerID(userPayload),
            resolver: 'RunAIAgentResolver',
            readStatus: () => runRef.current
                ? { runId: runRef.current.ID, status: runRef.current.Status }
                : undefined,
        });

        // executeAIAgent resolves on every failure and publishes the run's completion itself (PublishFinal, or
        // PublishFailure from its catch), so nothing here publishes one.
        const trailingArgs: [followHandoffs?: boolean, sideQuestionContext?: SideQuestionExecutionContext] =
            followHandoffs !== undefined || sideQuestionContext !== undefined
                ? [followHandoffs, sideQuestionContext]
                : [];
        const execPromise = this.executeAIAgent(
            p, dataSource, agentId, userPayload, messagesJson, sessionId, pubSub,
            data, payload, undefined, lastRunId, autoPopulateLastRunPayload,
            configurationId, conversationDetailId, createArtifacts, createNotification,
            sourceArtifactId, sourceArtifactVersionId, conversationId, runRef, planMode, requestedSkillIDs, taskGraphDebug,
            conversationHistoryFrom, trustReservedRunData, conversationBranchId, replyDetail,
            ...trailingArgs
        );
        execPromise.catch((error: unknown) => {
            // Only a broken executeAIAgent contract lands here. Logged rather than left as an unhandled rejection;
            // no completion is published, because executeAIAgent may already have sent one.
            LogError(`🔥 Fire-and-forget run of agent ${agentId} for session ${sessionId} rejected, which executeAIAgent never should`, undefined, error);
        }).finally(() => pulse.Stop());
    }

    /**
     * Load conversation history with attachments from database.
     * Builds ChatMessage[] with multimodal content blocks for attachments.
     *
     * LATENCY OPTIMIZATIONS (plans/agent-latency-optimization.md — Opts #3 and #8):
     *
     * Opt #3: This method now accepts conversationId directly instead of conversationDetailId.
     * Previously it loaded a ConversationDetail entity object just to extract its ConversationID
     * field — a redundant DB round-trip (~40ms) since the caller already has this information.
     * The caller (RunAIAgentFromConversationDetail) now loads the ConversationDetail once and
     * passes conversationId down.
     *
     * Opt #8: Switched from ResultType 'entity_object' to 'simple' with explicit Fields.
     * The history query only needs the window-assembly fields (ConversationWindowFields:
     * ID, Sequence, Role, Message, SummaryOfEarlierConversation, __mj_CreatedAt) from each
     * ConversationDetail record. Using 'entity_object' created full BaseEntity instances
     * with getters/setters, dirty tracking, and validation — none of which are needed for
     * read-only history assembly. The 'simple' result type returns plain JS objects,
     * reducing per-record overhead (~30ms total savings).
     */
    private async loadSideQuestionCombinedHistory(
        parentConversationId: string,
        parentBranchId: string | null,
        sideConversationId: string,
        contextUser: UserInfo,
        maxMessages: number,
        provider: IMetadataProvider,
        historyFrom?: Date
    ): Promise<ChatMessage[]> {
        const [parentRows, sideRows] = await Promise.all([
            ConversationEngine.LoadWindowRowsFresh(parentConversationId, contextUser, provider, historyFrom, parentBranchId),
            ConversationEngine.LoadWindowRowsFresh(sideConversationId, contextUser, provider, undefined, null)
        ]);
        // Omit blank in-progress assistant placeholders from the parent thread so an active parent turn's
        // empty row does not skew prefix history; live parent progress arrives in <mj-active-runs-snapshot>.
        const settledParentRows = parentRows.filter(
            (r) => !(r.Role !== 'User' && (!r.Message || !r.Message.trim()))
        );
        const [parentMessages, sideMessages] = await Promise.all([
            this.buildMessagesFromWindowRows(settledParentRows, contextUser, maxMessages, provider, undefined, historyFrom, 'auto'),
            this.buildMessagesFromWindowRows(sideRows, contextUser, maxMessages, provider)
        ]);
        const boundaryMessage = {
            role: 'user',
            content: `<${SIDE_QUESTION_THREAD_BOUNDARY_TAG}/>`,
            metadata: { sideQuestionThreadBoundary: true },
        } as ChatMessage;
        return [...parentMessages, boundaryMessage, ...sideMessages];
    }

    private async loadConversationHistoryWithAttachments(
        conversationId: string,
        contextUser: UserInfo,
        maxMessages: number,
        provider: IMetadataProvider,
        excludeDetailIds?: string[],
        /** History floor: only rows written at or after it are loaded, and no summary is used. */
        historyFrom?: Date,
        /** The branch whose path to load; null reads the trunk. */
        branchId?: string | null,
        /** Speaker attribution mode forwarded to `ConversationEngine.AssembleContextWindow`. */
        speakerAttribution?: 'off' | 'auto' | 'always'
    ): Promise<ChatMessage[]> {
        // Context windowing (summary boundary + raw tail, or legacy last-N when no
        // summary exists) shares ONE fold implementation with all other callers —
        // ConversationEngine.AssembleContextWindow — and the ROWS come from the
        // single-sourced fresh-per-request loader (same one the compaction pass uses).
        // Four deliberate properties vs. the engine's cached GetAgentContextWindow:
        //   1. Entity RLS applies (the engine path loads via a stored query with no
        //      row-level security — wrong for guest/widget-scoped users), and the
        //      process-global per-conversation cache — keyed by conversation, not user —
        //      can't leak the first toucher's row visibility to later callers.
        //   2. No server-side population of the engine's unbounded detail cache, and no
        //      cross-server staleness (a warm cache misses rows written by other nodes).
        //   3. Load failure THROWS → the mutation fails, instead of silently running
        //      the agent against zero history.
        //   4. A history floor (`historyFrom`) is applied in the query, so rows before it never
        //      leave the database, and again in the assembly, which then skips the summary.
        const rows = await ConversationEngine.LoadWindowRowsFresh(conversationId, contextUser, provider, historyFrom, branchId);
        return this.buildMessagesFromWindowRows(rows, contextUser, maxMessages, provider, excludeDetailIds, historyFrom, speakerAttribution);
    }

    private async buildMessagesFromWindowRows(
        rows: ConversationWindowSourceRow[],
        contextUser: UserInfo,
        maxMessages: number,
        provider: IMetadataProvider,
        excludeDetailIds?: string[],
        historyFrom?: Date,
        speakerAttribution?: 'off' | 'auto' | 'always'
    ): Promise<ChatMessage[]> {
        const window = ConversationEngine.AssembleContextWindow(rows, {
            maxTailMessages: maxMessages,
            excludeDetailIds,
            historyFrom,
            speakerAttribution
        });

        // Batch load input artifacts for the windowed messages. Since the backfill migration
        // (V202605271400__Backfill_Attachment_Artifacts) converted all legacy
        // ConversationDetailAttachment rows to artifact pairs, the artifact junction
        // is the single source of truth — no separate attachment query needed. The synthetic
        // summary message has no detail row and needs no enrichment.
        const messageIds = window
            .map(m => m.metadata?.conversationDetailId)
            .filter((id): id is string => !!id);
        const inputArtifactsByDetailId = await this.loadInputArtifactsBatch(messageIds, contextUser, provider);

        // Build ChatMessage array with attachments and input artifacts
        const messages: ChatMessage[] = [];

        for (const windowMessage of window) {
            const detailId = windowMessage.metadata?.conversationDetailId;
            const baseText = typeof windowMessage.content === 'string' ? windowMessage.content : '';
            const inputArtifacts =
                detailId && !windowMessage.metadata?.contentWithheld
                    ? (inputArtifactsByDetailId.get(detailId) || [])
                    : [];
            const validAttachments = await this.buildAttachmentsForArtifacts(inputArtifacts, contextUser, provider);

            // Build message content (with or without attachments)
            let content: ChatMessageContent;
            if (validAttachments.length > 0) {
                // Use ConversationUtility to build multimodal content blocks
                content = await ConversationUtility.BuildChatMessageContent(baseText, validAttachments);
            } else {
                content = baseText;
            }

            messages.push({
                role: windowMessage.role,
                content,
                metadata: windowMessage.metadata
            });
        }

        return messages;
    }

    /**
     * Converts a message's input artifact versions into inline attachment payloads,
     * honoring each artifact's delivery routing (inline vs. tools-only) via RouteArtifact.
     */
    private async buildAttachmentsForArtifacts(
        inputArtifacts: MJArtifactVersionEntity[],
        contextUser: UserInfo,
        provider: IMetadataProvider
    ): Promise<AttachmentData[]> {
        const validAttachments: AttachmentData[] = [];

        for (const artifactVersion of inputArtifacts) {
                const artifactMime = artifactVersion.MimeType || '';
                const fileName = artifactVersion.FileName ?? '';
                const ext = fileName.includes('.') ? fileName.split('.').pop() : undefined;
                const artifactType = ArtifactMetadataEngine.Instance.GetArtifactTypeByMimeType(artifactMime, ext);

                const decision = RouteArtifact({
                    TypeDefault: artifactType?.DefaultDeliveryMode ?? 'ToolsOnly',
                    ForceToolsOnly: artifactVersion.ForceToolsOnly,
                    mimeType: artifactMime,
                    SizeBytes: artifactVersion.ContentSizeBytes ?? 0,
                    InlineSizeCap: INLINE_SIZE_CAP,
                    ModelSupportsModality: () => true,
                    ModelName: '<resolver>',
                    ArtifactTypeName: artifactType?.Name ?? artifactMime,
                });

                if (artifactVersion.ContentMode === 'File' && artifactVersion.FileID) {
                    if (decision.delivery !== 'inline') {
                        if (decision.delivery === 'tools' && decision.Annotation) {
                            LogStatus(`[RunAIAgentResolver] ${decision.Annotation}`);
                        }
                        continue;
                    }
                    const fileContent = await this.downloadArtifactFileContent(artifactVersion, contextUser, provider);
                    if (fileContent) {
                        validAttachments.push({
                            type: ConversationUtility.GetAttachmentTypeFromMime(artifactMime),
                            mimeType: artifactMime || 'application/octet-stream',
                            fileName: artifactVersion.FileName || artifactVersion.Name || undefined,
                            sizeBytes: artifactVersion.ContentSizeBytes || undefined,
                            content: fileContent
                        });
                    }
                } else if (artifactVersion.Content) {
                    // Text-mode artifact (ContentMode = 'Text'). Honor the
                    // routing decision the same way as for file-mode.
                    if (decision.delivery !== 'inline') {
                        if (decision.delivery === 'tools' && decision.Annotation) {
                            LogStatus(`[RunAIAgentResolver] ${decision.Annotation}`);
                        }
                        continue;
                    }

                    const textContent = artifactVersion.Content;

                    // Media artifacts (image / audio / video) stored inline by
                    // the server hook arrive here as `Text` mode with a base64
                    // data URL in Content. We must route them as their native
                    // modality, not as text — otherwise the LLM sees the raw
                    // base64 as text content, can't process it, and either
                    // hallucinates or admits confusion. Use the artifact's
                    // declared MIME (not the wrapper string) so
                    // ConversationUtility builds the right content block type.
                    const mediaModality = artifactMime.startsWith('image/')
                        || artifactMime.startsWith('audio/')
                        || artifactMime.startsWith('video/');

                    if (mediaModality && textContent.startsWith('data:')) {
                        validAttachments.push({
                            type: ConversationUtility.GetAttachmentTypeFromMime(artifactMime),
                            mimeType: artifactMime,
                            fileName: artifactVersion.FileName || artifactVersion.Name || undefined,
                            sizeBytes: artifactVersion.ContentSizeBytes || undefined,
                            content: textContent,
                        });
                        continue;
                    }

                    const MAX_INLINE_ARTIFACT_CHARS = 10_000;
                    if (textContent.length > MAX_INLINE_ARTIFACT_CHARS) {
                        const preview = ArtifactToolManager.BuildInlinePreview(textContent, 5);
                        validAttachments.push({
                            type: 'Document' as AttachmentData['type'],
                            mimeType: 'text/plain',
                            fileName: undefined,
                            content: `[Artifact: ${artifactVersion.Name || 'Untitled'} — ${textContent.length.toLocaleString()} chars, accessible via artifact tools]\n\nPreview (first 5 rows per table):\n${preview}`
                        });
                    } else {
                        validAttachments.push({
                            type: 'Document' as AttachmentData['type'],
                            mimeType: 'text/plain',
                            fileName: artifactVersion.Name || 'artifact.txt',
                            content: `[Artifact: ${artifactVersion.Name || 'Untitled'}]\n\n${textContent}`
                        });
                    }
                }
            }

        return validAttachments;
    }

    /**
     * Batch load input artifact versions for conversation details.
     * Returns a map of ConversationDetailID -> ArtifactVersion[]
     */
    protected async loadInputArtifactsBatch(
        conversationDetailIds: string[],
        contextUser: UserInfo,
        provider: IMetadataProvider
    ): Promise<Map<string, MJArtifactVersionEntity[]>> {
        const map = new Map<string, MJArtifactVersionEntity[]>();
        if (conversationDetailIds.length === 0) return map;

        const rv = RunView.FromMetadataProvider(provider);
        const idList = conversationDetailIds.map(id => `'${id}'`).join(',');

        // Load ConversationDetailArtifact links with Direction='Input'
        const linksResult = await rv.RunView<MJConversationDetailArtifactEntity>({
            EntityName: 'MJ: Conversation Detail Artifacts',
            ExtraFilter: `ConversationDetailID IN (${idList}) AND Direction = 'Input'`,
            ResultType: 'entity_object'
        }, contextUser);

        if (!linksResult.Success || !linksResult.Results || linksResult.Results.length === 0) {
            return map;
        }

        // Load the referenced artifact versions
        const versionIds = linksResult.Results.map(l => `'${l.ArtifactVersionID}'`).join(',');
        const versionsResult = await rv.RunView<MJArtifactVersionEntity>({
            EntityName: 'MJ: Artifact Versions',
            ExtraFilter: `ID IN (${versionIds})`,
            ResultType: 'entity_object'
        }, contextUser);

        if (!versionsResult.Success || !versionsResult.Results) return map;

        // Enforce artifact read ACL via ArtifactPermissionEngine so conversation context loading never bypasses permissions (D3)
        const canReadByArtifactId = new Map<string, boolean>();
        for (const v of versionsResult.Results) {
            const artId = (v.ArtifactID ?? '').trim();
            if (!artId) {
                continue;
            }
            const lowerArtId = artId.toLowerCase();
            if (!canReadByArtifactId.has(lowerArtId)) {
                const perms = await ArtifactPermissionEngine.Instance.ResolvePermissions(
                    provider,
                    artId,
                    contextUser
                );
                canReadByArtifactId.set(lowerArtId, perms.CanRead === true);
            }
        }

        // Build a lookup of version ID -> readable version entity (keyed lowercase for case-insensitive UUID matching)
        const versionMap = new Map<string, MJArtifactVersionEntity>();
        for (const v of versionsResult.Results) {
            const lowerArtId = (v.ArtifactID ?? '').trim().toLowerCase();
            if (lowerArtId && canReadByArtifactId.get(lowerArtId) === true) {
                versionMap.set(v.ID.toLowerCase(), v);
            }
        }

        // Group by conversation detail ID
        for (const link of linksResult.Results) {
            const version = link.ArtifactVersionID
                ? versionMap.get(link.ArtifactVersionID.toLowerCase())
                : undefined;
            if (version) {
                const existing = map.get(link.ConversationDetailID) || [];
                existing.push(version);
                map.set(link.ConversationDetailID, existing);
            }
        }

        return map;
    }

    /**
     * Download file content from an artifact version's FileID.
     * Returns base64 data URL for extraction pipeline compatibility.
     * Uses the same downloadFileContent path as ConversationAttachmentService
     * to avoid Box driver path resolution issues.
     */
    private async downloadArtifactFileContent(
        artifactVersion: MJArtifactVersionEntity,
        contextUser: UserInfo,
        provider: IMetadataProvider
    ): Promise<string | null> {
        if (!artifactVersion.FileID) return null;

        try {
            // The attachment service returns base64 rather than a Buffer — `Buffer` is Node-only,
            // and removing it from that signature is what let the service stop depending on the
            // storage SDKs and become usable from browser and React Native hosts.
            const attachmentService = GetAttachmentService();
            const base64 = await attachmentService.DownloadFileContent(artifactVersion.FileID, contextUser, provider);
            if (!base64) return null;

            const mimeType = artifactVersion.MimeType || 'application/octet-stream';
            return `data:${mimeType};base64,${base64}`;
        } catch (err) {
            LogError(`Failed to download artifact file ${artifactVersion.FileID}: ${err}`);
            return null;
        }
    }

}

/**
 * Reads the `agentHistoryFrom` argument of `RunAIAgentFromConversationDetail`: an ISO-8601
 * timestamp. Absent means no floor. A value that is present but not a timestamp throws — a
 * floor the caller asked for must fail the request, never be dropped, since dropping it lets
 * the run read the history it was meant to keep out.
 */
function parseAgentHistoryFrom(raw?: string | null): Date | undefined {
    if (raw == null) return undefined;
    const parsed = new Date(raw);
    if (Number.isNaN(parsed.getTime())) {
        throw new Error(`agentHistoryFrom must be an ISO-8601 timestamp; received "${raw}"`);
    }
    return parsed;
}

function parseTaskGraphDebug(raw?: string): { paused?: boolean; breakpointStepIDs?: string[] } | undefined {
    if (!raw) return undefined;
    const parsed: unknown = SafeJSONParse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    const request = parsed as { paused?: unknown; breakpointStepIDs?: unknown };
    // Remembered breakpoints (#3798) travel as stable step IDs; Submit maps them to this run's task IDs.
    return BuildTaskGraphStartDebug({ paused: request.paused === true, breakpointStepIDs: request.breakpointStepIDs });
}