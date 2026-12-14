/**
 * @fileoverview Pure-TypeScript agent-run pipeline for conversations.
 *
 * Ported from `@memberjunction/ng-conversations/src/lib/services/conversation-agent.service.ts`,
 * scoped to the core `processMessage` flow. The Angular service's other helpers
 * (intent checking, sub-agent invocation, artifact lookup, configuration-preset
 * lookup) stay in the widget for now and can move in a follow-up — they aren't
 * needed to invoke an agent end-to-end.
 *
 * Replaces three Angular bindings from the original:
 * - `MJNotificationService.Instance.CreateSimpleNotification(...)` →
 *   {@link IConversationsRuntimeContext.Notification}.
 * - `AgentClientService` (Angular wrapper over `AgentClientSession`) →
 *   `AgentClientSession` used directly (already pure-TS).
 * - Hardcoded `Agents.find(a => a.Name === 'Sage')` → {@link DefaultAgentResolver}.
 *
 * @module @memberjunction/conversations-runtime
 */

import { BehaviorSubject, Observable } from 'rxjs';
import { IMetadataProvider, LogStatusEx, Metadata, UserInfo } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import {
    AgentClientSession,
    ClientToolRegistry,
    RunAgentFromConversationDetailParams,
} from '@memberjunction/ai-agent-client';
import {
    AIEngineBase,
    AIAgentPermissionHelper,
} from '@memberjunction/ai-engine-base';
import {
    AgentExecutionProgressCallback,
    EDGE_PRE_DISCOVERY_DATA_KEY,
    type EdgePreDiscoveryHint,
    ExecuteAgentResult,
    MJAIAgentEntityExtended,
    SanitizeEdgePreDiscoveryHint,
    coerceFailedExecuteAgentResult,
} from '@memberjunction/ai-core-plus';
import { MJConversationDetailEntity } from '@memberjunction/core-entities';
import type { AgentReplyAcknowledgement } from '@memberjunction/graphql-dataprovider';

import { IConversationsRuntimeContext } from '../context/IConversationsRuntimeContext';
import { DefaultAgentResolver } from '../default-agent/DefaultAgentResolver';

/**
 * Inputs to {@link ConversationAgentRunner.processMessage}. Replaces the original
 * service's positional parameter list with a typed struct so call sites don't
 * silently break when fields are added or reordered.
 */
export interface ProcessMessageInput {
    /** The conversation this message belongs to. */
    conversationId: string;
    /**
     * The just-sent user message. The turn answers it: the server loads the history around it and creates the agent's
     * reply row for it (only the server writes agent replies).
     */
    message: MJConversationDetailEntity;
    /**
     * Called once the server accepts the run, before any progress, with the reply row it created. Its ID keys the
     * run's progress and completion; its creation time starts the reply's timer.
     */
    onReplyAccepted?: (reply: AgentReplyAcknowledgement) => void;
    /**
     * Application context to inject into the agent's system prompt. Used by
     * embedders (Form Builder cockpit, Component Studio AI Assistant, future LXP)
     * to ground the agent in their UI state.
     */
    appContext?: Record<string, unknown> | null;
    /**
     * Optional progress callback. Mirrors the original service's signature —
     * embedders forward this through to the widget's progress UI.
     */
    onProgress?: AgentExecutionProgressCallback;
    /**
     * Per-request Plan Mode toggle. When true (and the resolved agent's SupportsPlanMode
     * capability is on), the root agent must present a plan for human approval before it
     * may execute Actions/Sub-Agents. Defaults off — no behavior change unless set.
     */
    planMode?: boolean;
    /**
     * Skill IDs the user requested via `/skill-name` mentions in the composer. Forwarded to the
     * server, which intersects them with the agent's accepted skills AND the user's Run permission
     * before any activate. Defaults to none.
     */
    requestedSkillIDs?: string[];
    /**
     * Optional explicit agent ID. When set, wins over the {@link DefaultAgentResolver}
     * chain. Mirrors the widget's `[DefaultAgentId]` input.
     */
    explicitAgentId?: string | null;
    /**
     * Application context for default-agent resolution. App-scoped Application
     * Settings beat the global default.
     */
    applicationId?: string | null;
    /**
     * The agents the conversation manager may delegate to. When set, `ALL_AVAILABLE_AGENTS`
     * (the list the manager routes from) is narrowed to these. Null or omitted keeps every agent
     * the user can run.
     */
    AllowedAgentIDs?: readonly string[] | null;
    /**
     * The first moment of the conversation this turn may read. Sent to the server only when set;
     * the server then loads the agent's history from there and skips its summary of earlier
     * messages.
     */
    AgentHistoryFrom?: Date | null;
    /**
     * The fork the reply and history run on, when the turn forks from `message` (such as Regenerate).
     * Null or omitted uses `message.BranchID`.
     */
    ReplyBranchID?: string | null;
    /**
     * Optional configuration preset ID (`MJAIAgentConfigurationEntity.ID`) selected by an `@agent` mention.
     */
    configurationId?: string | null;
    /** Maximum conversation history turns sent to the model (defaults to 20). */
    maxHistoryMessages?: number;
    /** Whether the agent may create persisted conversation artifacts on this turn (defaults to true). */
    createArtifacts?: boolean;
    /** Whether the server creates completion notifications for this turn (defaults to true). */
    createNotification?: boolean;
    /** When true, suppresses global error toast notifications (used by inline panels that render their own errors). */
    suppressErrorToast?: boolean;
    /** When false, omits this run from global `IsProcessing$` tracking (e.g. Side Question turns). Defaults to true. */
    trackGlobalProcessing?: boolean;
    /**
     * Optional untrusted advisory pre-discovery hint from client-side local ONNX/WASM inference.
     * Pre-filtered client-side against `availableAgents`, and always re-verified server-side.
     */
    EdgePreDiscoveryHint?: EdgePreDiscoveryHint | null;
}

/**
 * Narrows the agents the conversation manager may route to. A null or undefined list keeps them
 * all; an empty list leaves none, so the manager can only answer itself.
 *
 * @param agents The permission-filtered routing candidates.
 * @param allowedAgentIDs The host's allowed list.
 */
export function NarrowToAllowedAgents<T extends { ID: string }>(
    agents: T[],
    allowedAgentIDs: readonly string[] | null | undefined
): T[] {
    if (allowedAgentIDs == null) {
        return agents;
    }
    return agents.filter((agent) => allowedAgentIDs.some((id) => UUIDsEqual(id, agent.ID)));
}

/**
 * Core agent-run orchestrator. Wraps {@link AgentClientSession.RunAgentFromConversationDetail}
 * with conversation-aware glue: default-agent resolution, permission-filtered
 * candidate list for Sage's routing decisions, processing-state observable, and
 * adapter-routed user notifications.
 *
 * Usually accessed via `ConversationsRuntime.Instance.AgentRunner`.
 */
export class ConversationAgentRunner {
    private readonly session: AgentClientSession;
    private readonly _isProcessing$ = new BehaviorSubject<boolean>(false);
    /** Reference count of in-flight runs. This runner is a process-wide singleton that may
     *  service multiple conversations concurrently, so a plain boolean would be flipped to
     *  `false` by the first run to finish while others are still running. The counter keeps
     *  `isProcessing$` accurate as "is ANY run in flight". */
    private _activeRunCount = 0;
    private _provider: IMetadataProvider | null = null;

    /** Emits `true` while one or more agent runs are in flight, `false` otherwise. */
    public readonly IsProcessing$: Observable<boolean> = this._isProcessing$.asObservable();

    /** @deprecated Use {@link IsProcessing$}. */
    public get isProcessing$(): Observable<boolean> {
        return this.IsProcessing$;
    }

    /**
     * @param context Runtime context — used for notifications. Read on each call
     *     so adapter swaps after construction are picked up immediately.
     * @param toolRegistry Shared `ClientToolRegistry` — the runner's internal
     *     `AgentClientSession` uses this so tools registered on
     *     `ConversationsRuntime.Tools` are visible to the agent.
     * @param resolver The runtime's `DefaultAgentResolver` — used to pick the
     *     conversation manager agent when no explicit ID is supplied.
     */
    constructor(
        private readonly context: IConversationsRuntimeContext,
        toolRegistry: ClientToolRegistry,
        private readonly resolver: DefaultAgentResolver
    ) {
        this.session = new AgentClientSession(toolRegistry);
    }

    /**
     * Metadata provider — falls back to `Metadata.Provider` when unset. Setting
     * this forwards the provider to the internal `AgentClientSession` so GraphQL
     * calls target the right server in multi-provider scenarios.
     */
    public get Provider(): IMetadataProvider {
        return this._provider ?? Metadata.Provider;
    }
    public set Provider(value: IMetadataProvider | null) {
        this._provider = value;
        this.session.Provider = value;
    }

    /**
     * Process a user message through the default conversation manager agent. Mirrors
     * the original service's `processMessage(...)` flow, but with the three Angular
     * deps replaced (notification adapter, default-agent resolver, direct
     * `AgentClientSession`).
     *
     * @returns The agent's `ExecuteAgentResult`, or `null` if the agent failed and
     *     a notification was surfaced.
     */
    public async ProcessMessage(input: ProcessMessageInput): Promise<ExecuteAgentResult | null> {
        const agent = await this.resolveAgent(input);
        if (!agent) return null;

        const trackGlobalProcessing = input.trackGlobalProcessing !== false;
        try {
            if (trackGlobalProcessing) {
                this._activeRunCount++;
                this._isProcessing$.next(true);
            }

            const currentUser = this.Provider.CurrentUser;
            if (!currentUser) {
                console.warn(
                    '[ConversationAgentRunner] No current user available for permission filtering; using unfiltered agent list.'
                );
            }

            const candidateAgents = AIEngineBase.Instance.Agents.filter(
                (a) =>
                    !UUIDsEqual(a.ID, agent.ID) &&
                    !a.ParentID &&
                    a.Status === 'Active' &&
                    a.InvocationMode !== 'Sub-Agent'
            );

            const permittedAgents = currentUser
                ? await this.filterAgentsByPermissions(candidateAgents, currentUser)
                : candidateAgents;
            const availableAgents = NarrowToAllowedAgents(permittedAgents, input.AllowedAgentIDs);
            const sanitizedEdgeHint = input.EdgePreDiscoveryHint
                ? SanitizeEdgePreDiscoveryHint(input.EdgePreDiscoveryHint, availableAgents)
                : null;

            LogStatusEx({
                message: `[ConversationAgentRunner] Available agents for routing: ${availableAgents.length} (filtered from ${candidateAgents.length} candidates)`,
                verboseOnly: true,
            });

            const agentParams: RunAgentFromConversationDetailParams = {
                UserMessageId: input.message.ID,
                OnAccepted: input.onReplyAccepted,
                AgentId: agent.ID,
                ...(input.configurationId ? { ConfigurationId: input.configurationId } : {}),
                MaxHistoryMessages: input.maxHistoryMessages ?? 20,
                Data: {
                    ALL_AVAILABLE_AGENTS: availableAgents.map((a) => ({
                        ID: a.ID,
                        Name: a.Name,
                        Description: a.Description,
                    })),
                    ...(sanitizedEdgeHint ? { [EDGE_PRE_DISCOVERY_DATA_KEY]: sanitizedEdgeHint } : {}),
                    conversationId: input.conversationId,
                    latestMessageId: input.message.ID,
                    ...(input.appContext ? { appContext: input.appContext } : {}),
                    // Forward registered client tools so the LLM sees them in the prompt.
                    clientTools: this.session
                        .GetRegisteredTools()
                        .map((t) => ({
                            Name: t.Name,
                            Description: t.Description,
                            InputSchema: t.ParameterSchema,
                        })),
                },
                ...(input.planMode ? { PlanMode: true } : {}),
                ...(input.requestedSkillIDs?.length ? { RequestedSkillIDs: input.requestedSkillIDs } : {}),
                ...(input.AgentHistoryFrom ? { AgentHistoryFrom: input.AgentHistoryFrom } : {}),
                ...(input.ReplyBranchID ? { ReplyBranchId: input.ReplyBranchID } : {}),
                CreateArtifacts: input.createArtifacts ?? true,
                CreateNotification: input.createNotification ?? true,
                OnProgress: input.onProgress
                    ? (progress) =>
                          input.onProgress!({
                              step: progress.CurrentStep as
                                  | 'initialization'
                                  | 'validation'
                                  | 'prompt_execution'
                                  | 'action_execution'
                                  | 'subagent_execution'
                                  | 'decision_processing'
                                  | 'finalization',
                              percentage: progress.Percentage,
                              message: progress.Message,
                              metadata: progress.Metadata,
                          })
                    : undefined,
            };

            const runResult = await this.session.RunAgentFromConversationDetail(agentParams);

            if (runResult.Success && runResult.Result) {
                return runResult.Result as ExecuteAgentResult;
            }
            const errorMsg = runResult.ErrorMessage ?? 'Agent execution failed';
            console.error('[ConversationAgentRunner] Agent execution failed:', errorMsg);
            if (!input.suppressErrorToast) {
                this.context.Notification.Notify('error', errorMsg, 5_000);
            }
            return coerceFailedExecuteAgentResult(
                runResult.Result as ExecuteAgentResult | null | undefined,
                errorMsg,
            );
        } catch (error) {
            const errorMsg =
                'Error processing message through agent: ' +
                (error instanceof Error ? error.message : String(error));
            console.error('[ConversationAgentRunner] Error processing message:', error);
            if (!input.suppressErrorToast) {
                this.context.Notification.Notify('error', errorMsg, 5_000);
            }
            return coerceFailedExecuteAgentResult<ExecuteAgentResult>(undefined, errorMsg);
        } finally {
            if (trackGlobalProcessing) {
                this._activeRunCount = Math.max(0, this._activeRunCount - 1);
                this._isProcessing$.next(this._activeRunCount > 0);
            }
        }
    }

    /** @deprecated Use {@link ProcessMessage}. */
    public async processMessage(input: ProcessMessageInput): Promise<ExecuteAgentResult | null> {
        return this.ProcessMessage(input);
    }

    /** Tracks unavailable user-default IDs already surfaced to the user once per session. */
    private readonly _notifiedUnavailableDefaultIds = new Set<string>();

    /**
     * Resolve the agent that should handle this turn — explicit ID wins, then the user's
     * default / primary instance, then Application Settings, then the code-const fallback.
     * Surfaces a one-time non-blocking warning if the user's saved default is unavailable,
     * and notifies on total resolution failure rather than throwing.
     */
    private async resolveAgent(input: ProcessMessageInput): Promise<MJAIAgentEntityExtended | null> {
        try {
            const resolveOpts = {
                explicitAgentId: input.explicitAgentId,
                applicationId: input.applicationId,
                contextUser: this.Provider.CurrentUser ?? undefined,
                provider: this.Provider,
            };
            const result =
                typeof this.resolver.ResolveWithDetails === 'function'
                    ? await this.resolver.ResolveWithDetails(resolveOpts)
                    : { agent: await this.resolver.resolve(resolveOpts), source: 'code-fallback' as const };
            if (result.userDefaultUnavailable && result.unavailableUserDefaultAgentId) {
                const key = result.unavailableUserDefaultAgentId.toLowerCase();
                if (!this._notifiedUnavailableDefaultIds.has(key)) {
                    this._notifiedUnavailableDefaultIds.add(key);
                    const detail = result.userDefaultUnavailableReason
                        ? ` (${result.userDefaultUnavailableReason})`
                        : '';
                    this.context.Notification.Notify(
                        'warning',
                        `Your default agent is currently unavailable${detail}. Using ${result.agent.Name} instead.`,
                        6_000
                    );
                }
            }
            return result.agent;
        } catch (error) {
            const errorMsg =
                'Could not resolve a default conversation manager agent: ' +
                (error instanceof Error ? error.message : String(error));
            console.error('[ConversationAgentRunner] Agent resolution failed:', error);
            this.context.Notification.Notify('error', errorMsg, 5_000);
            return null;
        }
    }

    /**
     * Filter agents by the user's `run` permission. Identical to the original
     * service's helper — fails closed on per-agent error so we never expose an
     * agent the user shouldn't see.
     */
    private async filterAgentsByPermissions(
        agents: MJAIAgentEntityExtended[],
        user: UserInfo
    ): Promise<MJAIAgentEntityExtended[]> {
        const permittedAgents: MJAIAgentEntityExtended[] = [];
        for (const agent of agents) {
            try {
                const hasPermission = await AIAgentPermissionHelper.HasPermission(
                    agent.ID,
                    user,
                    'run'
                );
                if (hasPermission) {
                    permittedAgents.push(agent);
                }
            } catch (error) {
                console.error(
                    `[ConversationAgentRunner] Error checking permission for agent ${agent.Name}:`,
                    error
                );
                // Fail closed — exclude on error.
            }
        }
        return permittedAgents;
    }
}
