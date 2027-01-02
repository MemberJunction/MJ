import type { AgentRunLifecycleOutcome } from '../base-agent-types';
/**
 * @fileoverview Default pluggable implementation of {@link BaseAgentRunSetupHelper}.
 *
 * Orchestrates `ExecuteRun` (universal timeout/abort wiring, Pre-Work, Phases 1–3,
 * session-driven Realtime branch, iterative loop execution, finalization, and `EndRun`)
 * while composing {@link AgentRunInitializationHelper} and {@link AgentRunFinalizationHelper}.
 *
 * @module @memberjunction/ai-agents
 */

import {
    ResolveEffectiveWorkflowDurationCapMs,
    ResolveWorkflowStartedAtMs,
    WithAgentRunDataTrustApplied,
    type AgentChatMessage,
    type AgentConfiguration,
    type BaseAgentNextStep,
    type ExecuteAgentParams,
    type ExecuteAgentResult,
    type InputArtifact,
    type MJAIAgentEntityExtended,
    type SecondaryScopeValue,
} from '@memberjunction/ai-core-plus';
import { AgentTimeCeilingSeconds, ObjectiveProgressDeadline, ObjectiveProgressForAgent } from '../limits/ObjectiveProgress';
import { ActionEngineServer, RunWithObjectiveProgressGuard } from '@memberjunction/actions';
import type { ChatMessage } from '@memberjunction/ai';
import { AIAgentPermissionHelper } from '@memberjunction/ai-engine-base';
import { AIEngine } from '@memberjunction/aiengine';
import { Metadata, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { ConversationEngine } from '@memberjunction/core-entities';
import { CleanAndParseJSON, RegisterClass } from '@memberjunction/global';
import { ActiveRunGovernanceRegistry } from '../../ActiveRunGovernanceRegistry';
import { AssertSameDatabaseForAgentExecution } from '../../learning/CanonProviderCatalogCache';
import { InitializeMemoryToolManagerForRun } from '../../MemoryToolManager';
import { AgentDataPreloader } from '../../AgentDataPreloader';
import { AgentRunWatchdog } from '../../agent-run-watchdog';
import { AttachCanonContextBudgetStatsToRunData, IsCanonContextResolverEnabled } from '../../canon/CanonContextConfig';
import { CanonContextResolver } from '../../canon/CanonContextResolver';
import { BaseAgentType } from '../../agent-types/base-agent-type';
import type { LoopAgentTypePromptParams } from '../../agent-types/loop-agent-prompt-params';
import { OpeningRequestText } from '../../catalog-narrowing';
import { IsOpeningTurn } from '../../decision-discovery';
import { DEFAULT_AGENT_HELPER_KEY } from '../AgentHelperResolver';
import { GetElevatedFromPrincipal, IsElevatedOrAnonymousGuestRun } from '../ElevatedGuestPrincipal';
import type { AgentRunContext } from '../AgentRunContext'; import { IsCleanContextEnvelope } from '../AgentCapabilityEnvelopeHelper'; import { InjectAgentInboxPromptDigest } from '../prompt/AgentInboxDigestHelper';
import { EvaluateContextPayloadGuardrail } from '../limits/PayloadGuardrailHelper';
import { AgentLivenessWatchdog } from '../limits/AgentLivenessWatchdog';
import { AgentRunFinalizationHelper } from './AgentRunFinalizationHelper';
import { AgentRunInitializationHelper } from './AgentRunInitializationHelper';
import { BaseAgentRunSetupHelper } from './BaseAgentRunSetupHelper';

/**
 * Default pluggable run-setup and lifecycle helper registered under `'Default'`.
 */
@RegisterClass(BaseAgentRunSetupHelper, DEFAULT_AGENT_HELPER_KEY)
export class AgentRunSetupHelper extends BaseAgentRunSetupHelper {
    private readonly _init = new AgentRunInitializationHelper();
    private readonly _finalization = new AgentRunFinalizationHelper();
    private readonly _earlyFinalizedRuns = new WeakSet<AgentRunContext>();

    /**
     * Resets all mutable per-run state fields at the start of `ExecuteRun` so sequential
     * `BaseAgent.Execute()` calls on a reused `BaseAgent` instance never leak counters, outputs,
     * skills, feedback IDs, consults, or prompt/tool state across runs (C-R1-3).
     * Preserves caller/hierarchy inputs (`Depth`, `AgentHierarchy`, `ParentStepCounts`).
     */
    private resetPerRunState(ctx: AgentRunContext, params: ExecuteAgentParams): void {
        ctx.TreeBudget = undefined;
        ctx.TreePersistence = null;
        ctx.OwnsTreePersistence = false;
        ctx.RunInsertQueued = false;
        ctx.RunFinalized = false;
        ctx.AgentRun = null;
        ctx.PausedRunOutcome = null;
        if (!params.resumeCheckpointRunId) {
            ctx.PendingCheckpointPersistence = null;
        }
        ctx.ResolvedUserPolicy = null;
        ctx.ResumedCheckpointContext = null;
        ctx.PendingLoopCursorToResume = null;
        ctx.CooperativePauseState = null;
        ctx.CheckpointStepCostBaseline = 0;
        ctx.PriorNonStepCostUsd = 0;
        ctx.PriorNonStepTokensUsed = 0;
        ctx.FastJudgeCostUsd = 0;
        ctx.FastJudgeTokensUsed = 0;
        ctx.ReconciledFastJudgeInvocationIds.clear();
        ctx.CurrentLateJudgeScope = null;
        ctx.PriorDayCostBaselineUsd = undefined;
        ctx.PriorDayWallClockBaselineMs = undefined;
        ctx.LastObservedDaySnapshot = null;
        ctx.BudgetCostEvents = [];
        ctx.BudgetDayBaselines = {};
        ctx.LastRecordedCostUsd = 0;
        ctx.LastRemotePausePollMs = params.resumeCheckpointRunId ? 0 : Date.now();
        ctx.ProgressDetector.Reset();
        ctx.StuckDetector.Reset();
        ctx.FastConvergenceJudge.ResetTracking();

        ctx.ExecutionCounts.clear();
        ctx.FileOutputs.length = 0;
        ctx.MediaOutputs = [];
        ctx.QueuedActionableCommands = [];
        ctx.QueuedAutomaticCommands = [];
        ctx.FeedbackRequestId = undefined;
        ctx.ExecuteParams = undefined;
        ctx.MessageLifecycleCallback = undefined;
        ctx.AgentConfig = undefined;
        ctx.LastModelSelectionInfo = undefined;
        ctx.LastVolatileStateMessage = undefined;
        ctx.ResolvedTrailingStateMode = undefined;
        ctx.LastSentFingerprints = undefined;
        ctx.LastSentPrefix = undefined;
        ctx.Turn1InsertionIndex = -1;
        ctx.RunScope = undefined;
        ctx.AudienceReaders = undefined;
        ctx.AudienceSource = undefined;
        ctx.Hooks.ResetActionCircuitBreaker();
        ctx.ScratchpadManager.Clear();
        ctx.ArtifactToolManager.Clear();
        ctx.MemoryWriteManager.Clear();
        ctx.ActionSpilloverManager.Clear();
        ctx.ActivatedSkillIDs = [];
        ctx.ConversationSkillIDs = [];
        ctx.SkillInvocations = [];
        ctx.SubAgentRuns.length = 0;
        ctx.AllProgressSteps = [];
        ctx.PromptTurnCount = 0;
        ctx.LastRecordedPromptStack = null;
        ctx.PlanModeActive = false;
        ctx.PlanApproved = false;
        ctx.ActionResultCrush = undefined;
        ctx.InjectedMemory = { notes: [], examples: [] };
        ctx.InjectedRAG = null;
        ctx.CanonContext = null;
        ctx.HeldDecisions = undefined;
        ctx.HeldCompletionChanges = [];
        ctx.LastNativeTurnAppended = undefined;
        ctx.PendingAgentToolResults = undefined;
        ctx.NativeToolBindings = undefined;
        ctx.ConversationToolTurn = undefined;
        ctx.NativeControl = undefined;
        ctx.AgentTypePromptParams = undefined;
        ctx.AgentTypeState = null;
        ctx.AgentTypeInstance = undefined;
        ctx.AwaitingWorkflowTaskID = null;
        ctx.HandoffResult = null;
        ctx.ResolvedHandoffTarget = null;
        ctx.ResolvedStorageAccountId = null;
        ctx.LastSubAgentArtifactDirective = undefined;
        ctx.LastSubAgentPayloadArtifactTypeID = undefined;
        ctx.OpenSubAgentConsults.clear();
        ctx.SubAgentConsultRounds.clear();
        ctx.LoggedConsultUnsupportedAgentType = false;
        ctx.RealtimeInFlightTurns.clear();
        ctx.RealtimePersistQueues.clear();
        ctx.RealtimeRecording = null;
        ctx.RealtimeRecordingAccountId = null;
        ctx.EffectiveActions = [];
        ctx.EffectiveSubAgents = [];
        ctx.EffectiveCatalogComputed = false;
        ctx.ResetCapabilityEnvelopeForNewRun?.();
        ctx.ActiveToolPolicy = params.ToolPolicy;
        ctx.DynamicActionLimits = {};
        ctx.TaintedSources = [];
        ctx.CatalogNarrowing = undefined;
        ctx.OpeningRequest = '';
        ctx.RawOpeningRequest = '';
        ctx.RunExecutionScope = undefined;
        ctx.IsOpeningTurn = false;
        ctx.ValidationRetryCount = 0;
        ctx.GeneralValidationRetryCount = 0;
        ctx.ContextRecoveryAttempts = 0;
        ctx.TemplateEngineConfiguredForRun = false;
        ctx.LastRuntimeStateDeliveryCache = null;
    }

    public override async ExecuteRun<C, R>(
        ctx: AgentRunContext,
        params: ExecuteAgentParams<C>
    ): Promise<ExecuteAgentResult<R>> {
        this.resetPerRunState(ctx, params);
        const policyResolution = await ctx.Hooks.ResolveServerUserPolicy(params);
        ctx.ResolvedUserPolicy = policyResolution.policy;
        ctx.ActiveLimitsResolution = ctx.Hooks.ResolveFullRunLimits(params);
        ctx.ActiveBudgets = ctx.ActiveLimitsResolution.Limits.Budgets;
        const policyError = policyResolution.status === 'error' ? policyResolution.errorMessage ?? 'policy lookup failed' : undefined;
        const policy = ObjectiveProgressForAgent(params.agent?.ID);
        if (!policy) return this.executeGuardedRun<C, R>(ctx, params, false, policyError);
        // The ordinary activity watchdog is suspended for external actions. This independent
        // receipt window is not, and can only be renewed by a trusted class action.
        const controller = new AbortController();
        const upstream = params.cancellationToken;
        params.cancellationToken = upstream ? AbortSignal.any([upstream, controller.signal]) : controller.signal;
        try {
            const window = { InactivityTimeoutMs: Math.min(policy.InactivityTimeoutMs, ctx.ActiveLimitsResolution.Limits.Liveness.InactivityTimeoutMs) };
            return await RunWithObjectiveProgressGuard(window, controller, () => this.executeGuardedRun<C, R>(ctx, params, true, policyError));
        } finally {
            params.cancellationToken = upstream;
        }
    }

    private async executeGuardedRun<C, R>(
        ctx: AgentRunContext, params: ExecuteAgentParams<C>, objectiveProgress: boolean, policyError?: string
    ): Promise<ExecuteAgentResult<R>> {
        ctx.Hooks.EnsureTreeBudget(params);

        params = this.WithRunDataTrustApplied(ctx, params);
        ctx.Hooks.EnsureTreeBudget(params);

        ctx.ActiveProvider = params.provider ?? Metadata.Provider; // global-provider-ok: fallback when ExecuteAgentParams.provider is omitted
        ctx.Hooks.InitCurrentLateJudgeScope(params);

        const treeBudget = ctx.Hooks.EnsureTreeBudget(params);

        const ancestorEffectiveMaxTimeSec = AgentTimeCeilingSeconds(ctx, params.agent);
        const configuredMaxTimeMs =
            ancestorEffectiveMaxTimeSec !== undefined ? ancestorEffectiveMaxTimeSec * 1000 : undefined;
        const wallClockProvenance = ctx.ActiveLimitsResolution?.Provenance['Budgets.PerRun.MaxWallClockMs'];
        const explicitResolvedMaxWallClockMs =
            wallClockProvenance?.IsOverridden &&
            typeof wallClockProvenance.Value === 'number' &&
            wallClockProvenance.Value > 0
                ? wallClockProvenance.Value
                : undefined;
        const workflowDurationCapMs = ResolveEffectiveWorkflowDurationCapMs(treeBudget);
        const workflowStartedAtMs = ResolveWorkflowStartedAtMs(treeBudget);
        const workflowRemainingMs =
            workflowDurationCapMs !== undefined
                ? Math.max(0, workflowDurationCapMs - Math.max(0, Date.now() - workflowStartedAtMs))
                : undefined;
        const livenessConfig = ctx.ActiveLimitsResolution?.Limits.Liveness;
        const subclassDefaultTimeoutMs = ctx.HasCustomDefaultAgentTimeout ? ctx.DefaultAgentTimeoutMS : undefined;
        const explicitBaseCapMs =
            explicitResolvedMaxWallClockMs ?? params.maxExecutionTimeMs ?? configuredMaxTimeMs ?? subclassDefaultTimeoutMs;
        const baseOuterCeilingMs =
            explicitBaseCapMs ??
            (livenessConfig?.Enabled === false
                ? ctx.DefaultAgentTimeoutMS
                : (livenessConfig?.OuterMaxWallClockMs ?? ctx.DefaultAgentTimeoutMS));
        const outerCeilingMs = objectiveProgress
            ? ObjectiveProgressDeadline(ctx.ActiveLimitsResolution, explicitResolvedMaxWallClockMs, params.maxExecutionTimeMs,
                configuredMaxTimeMs, subclassDefaultTimeoutMs, workflowRemainingMs === undefined ? undefined : Math.max(1, workflowRemainingMs))
            : workflowRemainingMs !== undefined
                ? Math.min(baseOuterCeilingMs, Math.max(1, workflowRemainingMs))
                : baseOuterCeilingMs;
        const upstreamToken = params.cancellationToken;
        const initGuard = EvaluateContextPayloadGuardrail(ctx, params, params.payload);
        if (initGuard.Exceeded) {
            return ctx.Hooks.CreateFailureResult(initGuard.Reason ?? 'Maximum payload size limit exceeded', params.contextUser) as Promise<ExecuteAgentResult<R>>;
        }
        const budgetAbortSignal = (ctx.Hooks.HasExplicitWorkflowBudgetCaps(params) || treeBudget.maxTreePayloadBytes !== undefined)
            ? treeBudget.abortController?.signal
            : undefined;
        const timeoutController = new AbortController();
        const relayUpstreamAbort = () => {
            if (!timeoutController.signal.aborted) {
                timeoutController.abort(upstreamToken?.reason ?? 'upstream cancellation');
            }
        };
        const relayBudgetAbort = () => {
            if (!timeoutController.signal.aborted) {
                timeoutController.abort(
                    budgetAbortSignal?.reason ?? treeBudget.breachDiagnostic?.Reason ?? 'workflow budget exceeded'
                );
            }
        };
        if (upstreamToken) {
            if (upstreamToken.aborted) {
                relayUpstreamAbort();
            } else {
                upstreamToken.addEventListener('abort', relayUpstreamAbort, { once: true });
            }
        }
        if (budgetAbortSignal) {
            if (budgetAbortSignal.aborted) {
                relayBudgetAbort();
            } else {
                budgetAbortSignal.addEventListener('abort', relayBudgetAbort, { once: true });
            }
        }
        const livenessWatchdog = new AgentLivenessWatchdog({
            AgentName: params.agent.Name ?? 'Agent',
            // The independent receipt guard replaces activity-based liveness for these runs.
            Enabled: objectiveProgress ? false : livenessConfig?.Enabled ?? true,
            InactivityTimeoutMs: livenessConfig?.InactivityTimeoutMs,
            OuterMaxWallClockMs: outerCeilingMs,
            StreamChunkTouchThrottleMs: livenessConfig?.StreamChunkTouchThrottleMs,
            InactivityAbortReasonPrefix: ctx.AgentInactivityAbortReason,
            TimeoutAbortReasonPrefix: ctx.AgentTimeoutAbortReason,
        });
        livenessWatchdog.Start(timeoutController);
        ctx.LivenessWatchdog = livenessWatchdog;
        params.cancellationToken = timeoutController.signal;
        ctx.RunAbortController = timeoutController;

        try {
            if (policyError !== undefined) {
                throw new Error(`Fail-closed: unable to verify user agent policy (${policyError})`);
            }
            const preRunTreeBudgetCheck = ctx.Hooks.CheckTreeBudgetLimit(params);
            if (preRunTreeBudgetCheck.exceeded) {
                const reason = preRunTreeBudgetCheck.reason ?? 'Workflow budget exceeded before agent execution';
                ctx.Hooks.LogStatus(`⛔ ${reason}`, false, params);
                return (await ctx.Hooks.CreateFailureResult(reason, params.contextUser)) as ExecuteAgentResult<R>;
            }
            ctx.Hooks.LogStatus(`🤖 Starting execution of agent '${params.agent.Name}'`, true, params);

            await ctx.Hooks.InheritBoundActionParams(params);

            const wrappedParams: ExecuteAgentParams<C> = {
                ...params,
                onProgress: ctx.MessagingHelper.WrapProgressCallback(ctx, params.onProgress),
            };

            ctx.ExecuteParams = wrappedParams;
            ctx.Hooks.EnsureTreeBudget(wrappedParams);
            ctx.AgentConfig = undefined;
            ctx.LastModelSelectionInfo = undefined;
            ctx.LastVolatileStateMessage = undefined;
            ctx.HeldCompletionChanges = [];
            ctx.ResolvedTrailingStateMode = undefined;
            ctx.LastSentFingerprints = undefined;
            ctx.LastSentPrefix = undefined;
            ctx.Turn1InsertionIndex = -1;
            ctx.RunScope = undefined;
            ctx.Hooks.ResetActionCircuitBreaker();

            ctx.RawOpeningRequest = OpeningRequestText(params.conversationMessages);
            if (params.convertUIMarkupToPlainText !== false) {
                ctx.Hooks.ConvertUIMarkupInMessages(wrappedParams.conversationMessages);
            }

            ctx.ScratchpadManager.Clear();
            ctx.ArtifactToolManager.Clear();
            ctx.MemoryWriteManager.Clear();
            ctx.QueuedActionableCommands = [];
            ctx.QueuedAutomaticCommands = [];

            ctx.ConversationBranches =
                wrappedParams.conversationId && wrappedParams.ConversationBranchID
                    ? await ConversationEngine.LoadBranchesFresh(
                          wrappedParams.conversationId,
                          params.contextUser,
                          ctx.ProviderToUse
                      )
                    : [];
            ctx.ConversationToolManager.Initialize(
                wrappedParams.conversationId || null,
                params.contextUser,
                wrappedParams.ConversationHistoryFrom ?? null,
                wrappedParams.ConversationBranchID ?? null,
                ctx.ConversationBranches,
                ctx.ProviderToUse
            );
            ctx.ConversationToolManager.SetSummaryHost(ctx.Hooks.BuildConversationSummaryHost(wrappedParams));

            this._init.InitializeArtifactToolWorkspace(ctx, wrappedParams);

            await ctx.Hooks.InitializeStartingPayload(wrappedParams);

            if (params.cancellationToken?.aborted) {
                ctx.Hooks.LogStatus(`⚠️ Agent '${params.agent.Name}' execution cancelled before start`, true, params);
                return (await ctx.Hooks.CreateCancelledResult(
                    'Cancelled before execution started',
                    params.contextUser
                )) as ExecuteAgentResult<R>;
            }

            const startingValidationResult = await ctx.Hooks.HandleStartingPayloadValidation(wrappedParams);
            if (startingValidationResult) {
                return startingValidationResult as ExecuteAgentResult<R>;
            }

            wrappedParams.onProgress?.({
                step: 'initialization',
                message: ctx.Hooks.BuildInitializationProgressMessage(params),
                metadata: {
                    stepCount: 0,
                    hierarchicalStep: ctx.Hooks.BuildHierarchicalStep(0, ctx.ParentStepCounts),
                },
            });

            // Opus R15 / Astra R15: Refuse cross-database agent execution fail-closed before Phase 1 ACL/RAG/memory.
            AssertSameDatabaseForAgentExecution(wrappedParams.provider ?? ctx.ProviderToUse ?? ctx.ActiveProvider, 'AgentRunSetupHelper');
            // PHASE 1 (parallel): Permission check + Engine init + AgentRun creation
            const [canRun] = await Promise.all([
                AIAgentPermissionHelper.HasPermission(params.agent.ID, params.contextUser, 'run'),
                ctx.Hooks.InitializeEngines(params.contextUser),
                ctx.Hooks.InitializeAgentRun(wrappedParams),
            ]);

            if (!canRun) {
                const errorMessage = `User ${params.contextUser.Email} does not have permission to run agent '${params.agent.Name}' (ID: ${params.agent.ID})`;
                await this.FailRunAtStart(ctx, errorMessage, params);
            }

            const bindingError = ctx.Hooks.BoundActionParamsError(params);
            if (bindingError) {
                ctx.Hooks.LogStatus(`🚫 ${bindingError}`, false, params);
                if (ctx.AgentRun) {
                    this.ReleaseFinishedRun(ctx, await this._finalization.PersistEarlyRunFailure(ctx, bindingError));
                }
                throw new Error(bindingError);
            }

            ctx.AudienceReaders = undefined;
            ctx.AudienceSource = undefined;
            ctx.ValidationRetryCount = 0;
            ctx.GeneralValidationRetryCount = 0;
            ctx.ContextRecoveryAttempts = 0;
            ctx.SubAgentConsultRounds.clear();
            ctx.OpenSubAgentConsults.clear();
            ctx.LoggedConsultUnsupportedAgentType = false;
            ctx.EffectiveActions = [];
            ctx.EffectiveSubAgents = [];
            ctx.EffectiveCatalogComputed = false;
            ctx.DynamicActionLimits = {};
            ctx.MediaOutputs = [];
            ctx.HandoffResult = null;
            ctx.ResolvedHandoffTarget = null;
            ctx.LastSubAgentArtifactDirective = undefined;
            ctx.LastSubAgentPayloadArtifactTypeID = undefined;
            this._init.SyncTaintAndArtifactTrustState(ctx, wrappedParams);
            ctx.MessageLifecycleCallback = params.onMessageLifecycle;
            ctx.CatalogNarrowing = undefined;
            ctx.OpeningRequest = OpeningRequestText(params.conversationMessages);
            ctx.RunExecutionScope = ctx.Hooks.RunPromptExecutionScope(params);
            ctx.IsOpeningTurn = IsOpeningTurn(params.conversationMessages);

            const audience = await ctx.Hooks.AudienceReadersFor(params);
            if ('Error' in audience) {
                await this.FailRunAtStart(ctx, audience.Error, params);
            }

            ctx.ResolvedStorageAccountId = await ctx.Hooks.GetStorageAccountID(wrappedParams);

            if (params.cancellationToken?.aborted) {
                return (await ctx.Hooks.CreateCancelledResult(
                    'Cancelled during initialization',
                    params.contextUser
                )) as ExecuteAgentResult<R>;
            }

            wrappedParams.onProgress?.({
                step: 'validation',
                message: ctx.Hooks.FormatHierarchicalMessage('Gathering context...'),
                metadata: {
                    stepCount: 0,
                    hierarchicalStep: ctx.Hooks.BuildHierarchicalStep(0, ctx.ParentStepCounts),
                },
            });

            const validationResult = await ctx.Hooks.ValidateAgentWithTracking(params.agent, params.contextUser);
            if (validationResult) return validationResult as ExecuteAgentResult<R>;

            // PHASE 2 (parallel): Config load + Data preload + Context memory + RAG + Continuation + Consults
            ctx.Hooks.LogStatus(`📋 Loading configuration for agent '${params.agent.Name}'`, true, params);

            // M7: Force SharedOnly (no userId) for elevated/anonymous guest runs so System/other-guest notes cannot leak.
            const effectiveReadUser = GetElevatedFromPrincipal(params) ?? params.contextUser;
            const isGuestOrElevatedRun = IsElevatedOrAnonymousGuestRun(params);
            const userId = isGuestOrElevatedRun ? undefined : (params.userId || params.contextUser?.ID);
            const forceSharedOnlyMemory = ctx.Hooks.RunAudienceAddsReader(params) || isGuestOrElevatedRun;
            const companyId = params.companyId;
            const lastUserMessage = params.conversationMessages
                .filter((m) => m.role === 'user')
                .pop() as AgentChatMessage | undefined;
            const inputText = lastUserMessage?.metadata?.rawContent ?? (lastUserMessage?.content || '');

            const runScope = ctx.Hooks.RunScopeForContext(params);
            InitializeMemoryToolManagerForRun(ctx.MemoryToolManager, params.agent, effectiveReadUser, ctx.ProviderToUse, ctx.AudienceReaders, userId, companyId, { SharedOnly: forceSharedOnlyMemory, PrimaryScopeEntityID: runScope.EntityID, PrimaryScopeRecordID: runScope.RecordID, SecondaryScopes: runScope.Secondary, SecondaryScopeConfig: ctx.Hooks.ParseSecondaryScopeConfig(params.agent) });
            const continuationMessage =
                wrappedParams.conversationMessages[wrappedParams.conversationMessages.length - 1];

            const memoryStagedMessages: ChatMessage[] = [];
            const ragStagedMessages: ChatMessage[] = [];
            const discoveryStagedMessages: ChatMessage[] = []; const inboxDigestStagedMessages: ChatMessage[] = [];
            // Findings 485 & 504: read the single host flag (default OFF); `params.useCanonContextResolver`
            // may ONLY opt OUT (`false`), never force the resolver ON when the host flag is OFF.
            // Finding 495 note: when CanonContextResolver is enabled, it replaces the legacy Phase-2
            // InjectContextMemory, InjectPreExecutionRAG, and InjectAgentPersonaAndInstructions paths;
            // subclass overrides of those three hooks are intentionally bypassed in unified Canon mode.
            const isCleanContext = IsCleanContextEnvelope(ctx, params);
            const useCanonResolver = isCleanContext || params.useCanonContextResolver === false
                    ? false
                    : await IsCanonContextResolverEnabled(
                          params.contextUser,
                          params.provider ?? ctx.ActiveProvider
                      );

            const [config, , , , , stoppedRunContinuation, , openConsults] = await Promise.all([
                ctx.Hooks.LoadAgentConfiguration(params.agent),
                ctx.Hooks.PreloadAgentData(wrappedParams),
                useCanonResolver
                    ? this.resolveUnifiedCanonContext(
                          ctx,
                          wrappedParams,
                          typeof inputText === 'string' ? inputText : '',
                          userId,
                          companyId,
                          runScope,
                          memoryStagedMessages,
                          forceSharedOnlyMemory
                      )
                    : isCleanContext ? Promise.resolve(null) : ctx.Hooks.InjectContextMemory(
                          typeof inputText === 'string' ? inputText : '',
                          params.agent,
                          userId,
                          companyId,
                          params.contextUser,
                          memoryStagedMessages,
                          runScope.EntityID,
                          runScope.RecordID,
                          runScope.Secondary,
                          ctx.Hooks.ParseSecondaryScopeConfig(params.agent),
                          forceSharedOnlyMemory
                      ),
                isCleanContext || useCanonResolver ? Promise.resolve(null) : ctx.Hooks.InjectPreExecutionRAG(
                          typeof inputText === 'string' ? inputText : '',
                          params.agent,
                          effectiveReadUser,
                          ragStagedMessages,
                          params.conversationMessages,
                          runScope.EntityID,
                          runScope.RecordID,
                          runScope.Secondary,
                          params.payload,
                          ctx.Hooks.ActiveSkillIDsForRun(params),
                          ctx.AudienceReaders ?? []
                      ),
                ctx.Hooks.InjectPriorTurnToolResults(wrappedParams),
                ctx.Hooks.LoadStoppedRunContinuation(wrappedParams),
                ctx.Hooks.InjectDecisionDiscovery(
                    params.agent,
                    params.contextUser,
                    discoveryStagedMessages,
                    params.data
                ),
                ctx.MessagingHelper.LoadOpenConsults(ctx, wrappedParams),
                InjectAgentInboxPromptDigest(ctx, wrappedParams, inboxDigestStagedMessages),
            ]);

            if (memoryStagedMessages.length || ragStagedMessages.length || discoveryStagedMessages.length || inboxDigestStagedMessages.length) {
                wrappedParams.conversationMessages.unshift(...memoryStagedMessages, ...ragStagedMessages, ...discoveryStagedMessages, ...inboxDigestStagedMessages);
            }

            ctx.Hooks.ApplyStoppedRunContinuation(wrappedParams, stoppedRunContinuation, continuationMessage);

            const messagesBeforeParts = new Set(wrappedParams.conversationMessages);
            // Finding 486: ALWAYS run InjectScopedPromptParts after `messagesBeforeParts` so scoped
            // prompt parts and `ReplaceScopedPartPlaceholders` behave identically with the Canon flag
            // ON or OFF (without duplication, since `resolveUnifiedCanonContext` skips scoped parts).
            ctx.Hooks.InjectScopedPromptParts(
                params.agent,
                wrappedParams.conversationMessages,
                runScope.EntityID,
                runScope.RecordID,
                runScope.Secondary
            );
            // Finding 486: when CanonContextResolver is ON, persona and stacked instance instructions
            // are already injected inside `<canon_context>` Tier 3 with D62 owner-isolation and
            // constraint-conflict enforcement, so we skip InjectAgentPersonaAndInstructions to avoid
            // duplicating them or bypassing D62 isolation.
            if (!useCanonResolver) {
                ctx.Hooks.InjectAgentPersonaAndInstructions(
                    params.agent,
                    wrappedParams.conversationMessages,
                    params.contextUser,
                    ctx.ResolvedUserPolicy
                );
            }
            await ctx.Hooks.ReplaceScopedPartPlaceholders(
                wrappedParams.conversationMessages,
                messagesBeforeParts,
                params.contextUser
            );

            ctx.MessagingHelper.ApplyOpenConsults(ctx, wrappedParams, openConsults, continuationMessage);

            if (!config.success) {
                ctx.Hooks.LogError(`Failed to load agent configuration: ${config.errorMessage}`, {
                    agent: params.agent,
                    category: 'AgentConfiguration',
                });
                return (await ctx.Hooks.CreateFailureResult(
                    config.errorMessage || 'Failed to load agent configuration',
                    params.contextUser
                )) as ExecuteAgentResult<R>;
            }

            // PHASE 3: Agent type initialization
            ctx.AgentConfig = config;
            await ctx.Hooks.InitializeAgentType(wrappedParams, config);

            if (ctx.AgentTypeInstance && ctx.Hooks.IsSessionDrivenAgentType(ctx.AgentTypeInstance)) {
                const audienceRefusal = ctx.Hooks.SessionAudienceRefusal(params);
                if (audienceRefusal) {
                    ctx.Hooks.LogError(audienceRefusal, { agent: params.agent, category: 'RealtimeSession' });
                    return (await ctx.Hooks.CreateFailureResult(
                        audienceRefusal,
                        params.contextUser
                    )) as ExecuteAgentResult<R>;
                }
                ctx.Hooks.LogStatus(
                    `🎙️ Agent '${params.agent.Name}' is session-driven — routing to RealtimeSessionRunner`,
                    true,
                    params
                );
                // Realtime sessions manage their own turn/idle lifecycle; suspend the sliding
                // inactivity timer so active audio/video sessions are not aborted at 15m while the
                // outer wall-clock ceiling remains enforced.
                livenessWatchdog.SuspendForExternalWait('realtime-session', 'session-driven-agent');
                try {
                    return await ctx.Hooks.ExecuteRealtimeSession<R>(wrappedParams, config);
                } finally {
                    livenessWatchdog.ResumeFromExternalWait('realtime-session');
                }
            }

            await ctx.Hooks.CheckPreTurnCompaction(wrappedParams, config);

            ctx.Hooks.LogStatus(`🚀 Executing agent '${params.agent.Name}' internal logic`, true, params);
            // Downstream subclasses overriding `executeAgentInternal` bypass BaseAgent's step/prompt
            // loop and may not emit progress callbacks on every internal operation. Suspend the
            // sliding inactivity timer for those custom drivers (outer wall-clock ceiling stays on).
            const customLoopWaitId = ctx.HasCustomExecuteAgentInternal ? 'custom-execute-agent-internal' : null;
            if (customLoopWaitId) {
                livenessWatchdog.SuspendForExternalWait(customLoopWaitId, 'custom-driver-loop');
            }
            let executionResult: { finalStep: BaseAgentNextStep<R>; stepCount: number };
            try {
                executionResult = await ctx.Hooks.ExecuteAgentInternal<R, C>(wrappedParams, config);
            } finally {
                if (customLoopWaitId) {
                    livenessWatchdog.ResumeFromExternalWait(customLoopWaitId);
                }
            }

            if (ctx.PausedRunOutcome) {
                return ctx.Hooks.BuildPausedExecuteResult<R>(ctx.PausedRunOutcome);
            }

            wrappedParams.onProgress?.({
                step: 'finalization',
                metadata: {
                    result: executionResult,
                    stepCount: executionResult.stepCount,
                    hierarchicalStep: ctx.Hooks.BuildHierarchicalStep(executionResult.stepCount, ctx.ParentStepCounts),
                },
                message: ctx.Hooks.FormatHierarchicalMessage('Wrapping up...'),
            });

            ctx.Hooks.LogStatus(`✅ Finalizing execution for agent '${params.agent.Name}'`, true, params);
            const finalPayload = executionResult.finalStep.newPayload || executionResult.finalStep.previousPayload;

            let stepToFinalize = executionResult.finalStep;
            if (executionResult.finalStep.step === 'Chat' && !ctx.AwaitingWorkflowTaskID) {
                this._earlyFinalizedRuns.add(ctx);
                try {
                    await ctx.Hooks.FinalizeRun('awaiting_feedback');
                } catch (finalizeErr) {
                    stepToFinalize = { ...executionResult.finalStep, step: 'Failed', errorMessage: finalizeErr instanceof Error ? finalizeErr.message : String(finalizeErr) };
                }
                if (ctx.AgentRun?.Status === 'Failed') {
                    stepToFinalize = { ...executionResult.finalStep, step: 'Failed', errorMessage: ctx.AgentRun.ErrorMessage || executionResult.finalStep.errorMessage || 'Sandbox hibernation checkpoint failed' };
                }
            }
            const finalResult = await ctx.Hooks.FinalizeAgentRun<R>(stepToFinalize, finalPayload, params.contextUser);
            if (finalResult.success && ctx.AgentRun?.Status === 'AwaitingFeedback') {
                await ctx.Hooks.OnPausePersistenceConfirmed?.();
            }
            return finalResult;
        } catch (error) {
            const errMsg = error instanceof Error ? error.message : String(error);
            if (params.cancellationToken?.aborted || errMsg === 'Cancelled during execution') {
                const reason =
                    typeof timeoutController.signal.reason === 'string' ? timeoutController.signal.reason : errMsg;
                ctx.Hooks.LogStatus(`⚠️ Agent '${params.agent.Name}' execution cancelled: ${reason}`, true, params);
                return (await ctx.Hooks.CreateCancelledResult(
                    reason || 'Cancelled due to error during execution',
                    params.contextUser
                )) as ExecuteAgentResult<R>;
            }
            ctx.Hooks.LogError(error instanceof Error ? error : errMsg, {
                agent: params.agent,
                category: 'AgentExecution',
                severity: 'critical',
            });
            return (await ctx.Hooks.CreateFailureResult(errMsg, params.contextUser)) as ExecuteAgentResult<R>;
        } finally {
            livenessWatchdog.Stop();
            ctx.LivenessWatchdog = null;
            if (upstreamToken) {
                upstreamToken.removeEventListener('abort', relayUpstreamAbort);
            }
            if (budgetAbortSignal) {
                budgetAbortSignal.removeEventListener('abort', relayBudgetAbort);
            }
            params.cancellationToken = upstreamToken;
            ctx.RunAbortController = null;
            await this.EndRun(ctx, params);
        }
    }

    public override async EndRun(ctx: AgentRunContext, params: ExecuteAgentParams): Promise<void> {
        const hasPendingPausePersistence = Boolean(
            ctx.PendingCheckpointPersistence ||
                (ctx.AgentRun?.ID &&
                    ActiveRunGovernanceRegistry.Instance.IsPausePersistencePending(ctx.AgentRun.ID, ctx.ActiveProvider))
        );
        if (ctx.AgentRun?.ID && !hasPendingPausePersistence) {
            AgentRunWatchdog.Instance.Untrack(ctx.AgentRun.ID);
            ActiveRunGovernanceRegistry.Instance.UnregisterActiveRun(ctx.AgentRun.ID, ctx.ActiveProvider);
        }
        if (ctx.CooperativePauseState && ctx.CooperativePauseState.Waiters.length > 0) {
            const summary =
                ctx.PausedRunOutcome?.PauseResult.Checkpoint.Summary ?? 'Run finished before safe-point pause';
            const waiters = [...ctx.CooperativePauseState.Waiters];
            ctx.CooperativePauseState.Waiters.length = 0;
            const isPending = Boolean(ctx.PausedRunOutcome?.PausePersistencePending || hasPendingPausePersistence);
            for (const resolve of waiters) {
                resolve(
                    ctx.PausedRunOutcome
                        ? {
                              Paused: !isPending,
                              ...(isPending ? { Pending: true } : {}),
                              CheckpointID: ctx.PausedRunOutcome.PauseResult.Checkpoint.CheckpointID,
                              Status: isPending ? 'PausePersistencePending' : (ctx.AgentRun?.Status ?? 'Paused'),
                              Summary: summary,
                          }
                        : null
                );
            }
        }
        ctx.CooperativePauseState = null;
        ctx.Hooks.SkipHeldDecisions(params, ctx.Hooks.RunEndForHeldDecisions());
        this.ReleasePerRunDataCache(ctx);
        try {
            await ctx.ArtifactToolManager.NotifyRunCompleted();
        } catch (presenceErr) {
            ctx.Hooks.LogError(presenceErr instanceof Error ? presenceErr : String(presenceErr), {
                category: 'ArtifactPresenceExit',
            });
        }
        if (!this._earlyFinalizedRuns.delete(ctx)) { await ctx.Hooks.FinalizeRun(this.DeriveRunOutcome(ctx)); }
        await this._finalization.ReleaseTreePersistence(ctx);
        this.ClearRunBoundState(ctx);
    }

    public override async FailRunAtStart(
        ctx: AgentRunContext,
        errorMessage: string,
        params: ExecuteAgentParams
    ): Promise<never> {
        ctx.Hooks.LogStatus(`🚫 ${errorMessage}`, false, params);
        await this._finalization.PersistEarlyRunFailure(ctx, errorMessage, true);
        throw new Error(errorMessage);
    }

    public override ClearRunBoundState(ctx: AgentRunContext): void {
        ctx.ExecuteParams = undefined;
        ctx.MessageLifecycleCallback = undefined;
        ctx.RunScope = undefined;
        ctx.AudienceReaders = undefined;
        ctx.AudienceSource = undefined;
        ctx.ConversationToolManager.Clear();
        ctx.MemoryToolManager?.Clear();
        ctx.ConversationBranches = [];
        ctx.ActionSpilloverManager.Clear();
    }

    public override ReleasePerRunDataCache(ctx: AgentRunContext): void {
        if (ctx.AgentRun?.ID) {
            AgentDataPreloader.Instance.clearRunCache(ctx.AgentRun.ID);
        }
    }

    public override async FinalizeRun(
        _ctx: AgentRunContext,
        _outcome: AgentRunLifecycleOutcome
    ): Promise<void> {
        // Intentionally empty — subclasses override as needed.
    }

    public override DeriveRunOutcome(ctx: AgentRunContext): AgentRunLifecycleOutcome {
        switch (ctx.AgentRun?.Status) {
            case 'Cancelled':
                return 'cancelled';
            case 'Failed':
                return 'failure';
            case 'AwaitingFeedback':
                return 'awaiting_feedback';
            default:
                return 'success';
        }
    }

    public override IsSessionDrivenAgentType(_ctx: AgentRunContext, agentType: BaseAgentType): boolean {
        return (agentType as Partial<{ IsSessionDriven: boolean }>).IsSessionDriven === true;
    }

    public override async InitializeAgentType(
        ctx: AgentRunContext,
        params: ExecuteAgentParams,
        config: AgentConfiguration
    ): Promise<void> {
        const instance = await BaseAgentType.GetAgentTypeInstance(config.agentType);
        ctx.AgentTypeInstance = instance;
        ctx.AgentTypeState = await instance.InitializeAgentTypeState(params);
    }

    public override PreloadAgentData(ctx: AgentRunContext, params: ExecuteAgentParams): Promise<void> {
        return this._init.PreloadAgentData(ctx, params);
    }

    public override WithRunDataTrustApplied<C>(
        ctx: AgentRunContext,
        params: ExecuteAgentParams<C>
    ): ExecuteAgentParams<C> {
        const { Params, StrippedKeys } = WithAgentRunDataTrustApplied(params);
        if (StrippedKeys.length > 0) {
            ctx.Hooks.LogStatus(
                `🔒 Ignored reserved run-data key(s) ${StrippedKeys.join(', ')} for agent '${params.agent?.Name}' ` +
                    `(user ${params.contextUser?.Email ?? 'unknown'}): a run's scope and agent-type parameters come from the ` +
                    `ExecuteAgentParams fields, or from data only when the server sets TrustReservedRunData.`,
                false,
                params
            );
        }
        return Params;
    }

    public override async InitializeEngines(_ctx: AgentRunContext, contextUser?: UserInfo): Promise<void> {
        await ActionEngineServer.Instance.Config(false, contextUser);
        await AIEngine.Instance.Config(false, contextUser);
    }

    public override ValidateRunChain(ctx: AgentRunContext, lastRunId: string, contextUser?: UserInfo, preloadedLastRun?: { LastRunID?: string | null } | null): Promise<void> {
        return this._init.ValidateRunChain(ctx, lastRunId, contextUser, preloadedLastRun);
    }

    public override ValidateAgent(ctx: AgentRunContext, agent: MJAIAgentEntityExtended): Promise<ExecuteAgentResult | null> {
        return this._init.ValidateAgent(ctx, agent);
    }

    public override LoadAgentConfiguration(ctx: AgentRunContext, agent: MJAIAgentEntityExtended): Promise<AgentConfiguration> {
        return this._init.LoadAgentConfiguration(ctx, agent);
    }

    public override InitializeAgentRun(ctx: AgentRunContext, params: ExecuteAgentParams): Promise<void> {
        return this._init.InitializeAgentRun(ctx, params);
    }

    public override RestorePausedRunFromCheckpoint(ctx: AgentRunContext, params: ExecuteAgentParams, runProvider: IMetadataProvider): Promise<void> {
        return this._init.RestorePausedRunFromCheckpoint(ctx, params, runProvider);
    }

    public override ResolvePlanModeGate(ctx: AgentRunContext, params: ExecuteAgentParams): Promise<{ active: boolean; approved: boolean }> {
        return this._init.ResolvePlanModeGate(ctx, params);
    }

    public override ValidateAgentWithTracking(ctx: AgentRunContext, agent: MJAIAgentEntityExtended, contextUser: UserInfo): Promise<ExecuteAgentResult | null> {
        return this._init.ValidateAgentWithTracking(ctx, agent, contextUser);
    }

    public override async GetStorageAccountID(
        _ctx: AgentRunContext,
        params: ExecuteAgentParams
    ): Promise<string | null> {
        return AIEngine.Instance.ResolveAgentStorageAccountID(params.agent, params.override?.storageAccountId);
    }

    public override AreArtifactToolsEnabled(ctx: AgentRunContext, params?: ExecuteAgentParams): boolean {
        if (!ctx.ArtifactToolManager.IsWorkspaceEnabled()) {
            return false;
        }
        const overrideParams = params?.data?.__agentTypePromptParams as Partial<LoopAgentTypePromptParams> | undefined;
        if (overrideParams?.includeArtifactToolsDocs !== undefined) {
            return overrideParams.includeArtifactToolsDocs !== false;
        }
        const mergedParams = ctx.AgentTypePromptParams as Partial<LoopAgentTypePromptParams> | undefined;
        if (mergedParams !== undefined) {
            return mergedParams.includeArtifactToolsDocs !== false;
        }
        const rawAgentParams = params?.agent?.AgentTypePromptParams;
        if (typeof rawAgentParams === 'string' && rawAgentParams.trim().length > 0) {
            const parsed = CleanAndParseJSON<Partial<LoopAgentTypePromptParams>>(rawAgentParams, false);
            if (parsed?.includeArtifactToolsDocs === false) {
                return false;
            }
        }
        return true;
    }

    public override GetAgentTypeName(_ctx: AgentRunContext, typeID: string): string {
        return this._init.GetAgentTypeName(typeID);
    }

    public override GetValueListItems(_ctx: AgentRunContext, valueListID: string): string[] | null {
        return this._init.GetValueListItems(valueListID);
    }

    public override GetActionCategoryName(_ctx: AgentRunContext, categoryID: string): string {
        return this._init.GetActionCategoryName(categoryID);
    }

    public override AssertLastRunIdIsUUID(_ctx: AgentRunContext, lastRunId: string | undefined): void {
        this._init.AssertLastRunIdIsUUID(lastRunId);
    }

    public override FlushPromptRunnerSaves(ctx: AgentRunContext): Promise<void> {
        return this._finalization.FlushPromptRunnerSaves(ctx);
    }

    public override CreateFailureResult(ctx: AgentRunContext, errorMessage: string, contextUser?: UserInfo): Promise<ExecuteAgentResult> {
        return this._finalization.CreateFailureResult(ctx, errorMessage, contextUser);
    }

    public override CreateCancelledResult(ctx: AgentRunContext, message: string, contextUser?: UserInfo): Promise<ExecuteAgentResult> {
        return this._finalization.CreateCancelledResult(ctx, message, contextUser);
    }

    public override ReleaseFinishedRun(ctx: AgentRunContext, saved: boolean): void {
        this._finalization.ReleaseFinishedRun(ctx, saved);
    }

    public override FinalizeAgentRun<P>(ctx: AgentRunContext, finalStep: BaseAgentNextStep, payload?: P, contextUser?: UserInfo): Promise<ExecuteAgentResult<P>> {
        return this._finalization.FinalizeAgentRun(ctx, finalStep, payload, contextUser);
    }

    /** Unified Phase-2 context resolution via {@link CanonContextResolver} (Findings 485–488). */
    private async resolveUnifiedCanonContext<C>(
        ctx: AgentRunContext,
        params: ExecuteAgentParams<C>,
        inputText: string,
        userId: string | undefined,
        companyId: string | undefined,
        runScope: { EntityID?: string; RecordID?: string; Secondary?: Record<string, SecondaryScopeValue> },
        stagedMessages: ChatMessage[],
        forceSharedOnlyMemory: boolean = false
    ): Promise<void> {
        const opts = params.canonContextOptions;
        const result = await new CanonContextResolver().Resolve({
            Question: inputText,
            GraphName: opts?.graphName, GraphNames: opts?.graphNames,
            // Server-caller-only seeds (never model-facing tool input); question-driven runs omit seeds.
            Seeds: opts?.seeds?.map((s) => ({ EntityName: s.entityName, RecordID: s.recordId, EntityID: s.entityId })),
            MaxDepth: opts?.maxDepth, MaxNodes: opts?.maxNodes,
            IncludeProposed: opts?.includeProposed, AsOfDate: opts?.asOfDate,
            AutoParseAsOfDate: opts?.autoParseAsOfDate, AsOfDateParseOptions: opts?.asOfDateParseOptions,
            ClarifiedTerms: opts?.clarifiedTerms, StickyClarifiedTerms: opts?.stickyClarifiedTerms,
            IncludeSynonymsInPrompt: opts?.includeSynonymsInPrompt,
            RecordRetrievedTelemetry: opts?.recordRetrievedTelemetry,
            EmitGapAlerts: opts?.emitGapAlerts,
            // Finding 488: agent runs emit gap alerts ONLY for hidden/withheld hits (not every chat fragment).
            GapAlertPolicy: opts?.gapAlertPolicy ?? 'hidden-only',
            Budget: opts ? {
                MaxTotalItems: opts.maxTotalItems, MaxTotalChars: opts.maxTotalChars,
                MaxConcepts: opts.maxConcepts, MaxNotes: opts.maxNotes,
                MaxExamples: opts.maxExamples, MaxSearchResults: opts.maxSearchResults,
            } : undefined,
            Agent: params.agent, IncludeScopedPromptParts: false,
            InstanceAgentID: params.agent?.ID ?? null, InstanceBaseAgentID: params.agent?.BaseAgentID ?? null,
            InstanceOwnerUserID: params.agent?.OwnerUserID ?? null, InstanceAdditionalInstructions: params.agent?.AdditionalInstructions ?? null,
            AgentRunID: ctx.AgentRun?.ID ?? null, AgentSessionID: params.agentSessionID ?? null,
            ConversationDetailID: params.conversationDetailId ?? null, ConversationID: params.conversationId,
            ConversationMessages: params.conversationMessages, UserID: userId, CompanyID: companyId,
            PrimaryScopeEntityID: runScope.EntityID, PrimaryScopeRecordID: runScope.RecordID,
            SecondaryScopes: runScope.Secondary, SecondaryScopeConfig: ctx.Hooks.ParseSecondaryScopeConfig(params.agent),
            Payload: params.payload, ActiveSkillIDs: ctx.Hooks.ActiveSkillIDsForRun(params),
            AudienceReaders: ctx.AudienceReaders ?? [], ForceSharedOnlyMemory: forceSharedOnlyMemory, UserPolicy: ctx.ResolvedUserPolicy,
            MemoryObservability: ctx.Hooks.MemoryObservability(ctx.AgentRun),
            ContextUser: GetElevatedFromPrincipal(params) ?? params.contextUser, Provider: params.provider ?? ctx.ActiveProvider,
        });

        ctx.CanonContext = result;
        ctx.InjectedMemory = {
            notes: [...result.ConstraintNotes, ...result.CanonicalBehaviorNotes, ...result.ProvisionalNotes, ...result.EstablishedNotes],
            examples: [...result.Examples],
        };
        ctx.InjectedRAG = result.RAGResult;
        // Finding 487 (D38): record BudgetStats on ctx.AgentRun.Data and log any caps hit.
        if (ctx.AgentRun) {
            ctx.AgentRun.Data = AttachCanonContextBudgetStatsToRunData(ctx.AgentRun.Data, result.BudgetStats);
        }
        if (result.BudgetStats.CapsHit.length > 0) {
            ctx.Hooks.LogStatus(
                `[CanonContext] Budget caps hit: ${result.BudgetStats.CapsHit.join(', ')} (items=${result.BudgetStats.TotalItems}, chars=${result.BudgetStats.TotalChars}, dropped=${result.BudgetStats.ItemsDroppedForBudget})`,
                true,
                params
            );
        }
        if (result.PromptText) {
            stagedMessages.push({ role: 'system', content: result.PromptText });
        }
    }
}
