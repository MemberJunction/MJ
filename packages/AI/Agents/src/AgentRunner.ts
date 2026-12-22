/**
 * @fileoverview AgentRunner provides a thin wrapper for executing AI agents
 * using the MemberJunction AI Agent framework.
 * 
 * This module handles agent instantiation through {@link CreateAgentInstance}, so the
 * subclass named by the agent's own DriverClass runs (or the plain BaseAgent when it names none).
 * 
 * @module @memberjunction/ai-agents
 * @author MemberJunction.com
 * @since 2.49.0
 */

import { createHash, randomUUID } from 'node:crypto';
import { BaseEntity, LogError, LogStatusEx, IsVerboseLoggingEnabled, LogStatus, Metadata, RunView, RunQuery, UserInfo, IMetadataProvider, DatabaseProviderBase, ProviderType } from '@memberjunction/core';
import { MJGlobal, UUIDsEqual, NormalizeUUID, IsValidUUID, EscapeSQLString, IndexByUUID } from '@memberjunction/global';
import { AIEngine } from '@memberjunction/aiengine';
import { ChatMessage } from '@memberjunction/ai';
import {
    ExecuteAgentResult, ExecuteAgentParams, MediaOutput, FileOutputRef, InputArtifact, ArtifactDirective, ResolvePromptRunUserID,
    WithAgentRunDataTrustApplied, MJAIAgentEntityExtended, MJAIAgentRunEntityExtended, MJAIAgentRunStepEntityExtended,
    AgentHandoffResult, AgentExecutionProgressCallback, AgentExecutionStreamingCallback,
    CreateWorkflowBudget, SynchronizeWorkflowBudget,
    AI_EXPERIMENT_UNSUPPORTED_OVERRIDE_ERROR_CODE,
    AIExperimentContextManager, AIExperimentInterceptorRegistry,
    DetermineExperimentOriginExclusion, GetUnsupportedExperimentOverrides, SanitizeExperimentErrorCode,
    type AIExperimentContext, type AIExperimentExecutionOutcome,
    type AIExperimentExposureResult, type AIExperimentOriginExclusionReason,
    type AIExperimentRoutingDecision, type IAIExperimentInterceptor,
} from '@memberjunction/ai-core-plus';
import { FormatUserFacingPauseMessage } from './helpers/limits/PauseMessageFormatter';
import { ResolveConversationAgentPreset, AgentPresetSource } from '@memberjunction/ai-engine-base';
import { PlanArtifactTarget, IsKnownArtifactBehavior, ArtifactTargetPlan } from './artifact-target-plan';
import { CheckExistingOutputLinksOnConversationPath, SerializeCanonicalJson } from './artifact-reuse-path';
import { PersistArtifactWithVersionResilient, RecordArtifactFailureOnDetail, SaveEntityWithTransientRetry } from './artifact-save-retry';
import { GetArtifactLiveContentReaderHook } from './artifact-presence-locator';
import { CreateAgentInstance } from './agent-instance';
import { HostAllowedAgentIDs } from './decision-discovery';
import { ResolveHandoffTarget, HandoffRefusalReasonText } from './handoff-target';
import { SafeResolveEffectiveAgentProperties } from './helpers/AgentHelperResolver';
import { IsUntrustedExternalSenderRun } from './helpers/actions/AgentActionPolicyHelper';
import { ApplyTurnSourceProvenanceToRun, StampConversationDetailSourceProvenance, type TurnSourceProvenance } from './turn-source-provenance';
import { AgentAudienceAddsReader } from './agent-audience';
import {
    MJConversationEntity, MJConversationDetailEntity, MJConversationDetailEntityExtended, MJArtifactEntity, MJArtifactVersionEntity,
    MJArtifactPermissionEntity, MJConversationDetailArtifactEntity, MJAIAgentRunMediaEntity, MJAIAgentConfigurationEntity,
    MJEnvironmentEntityExtended, ArtifactMetadataEngine, ArtifactPermissionEngine, ConversationEngine, ExtractBase64FromDataUrl, DecideInlineStorage
} from '@memberjunction/core-entities';
import { ActionEngineServer } from '@memberjunction/actions';
import { UserCache } from '@memberjunction/generic-database-provider';
import { FileStorageEngine } from '@memberjunction/storage';

/** JSON-compatible primitive or structural value used internally by AgentRunner without falling back to `any`/`unknown`. */
type AgentRunnerJsonScalar = string | number | boolean | null | undefined;
type AgentRunnerJsonValue = AgentRunnerJsonScalar | AgentRunnerJsonValue[] | { [key: string]: AgentRunnerJsonValue };
type AgentRunnerJsonObject = Record<string, AgentRunnerJsonValue>;

interface SqlBackedTableShape {
    metadata?: {
        sql?: string;
        rowCount?: number;
        executionTimeMs?: number;
    };
    rows?: AgentRunnerJsonObject[];
}

interface SqlBackedPayloadShape {
    metadata?: {
        sql?: string;
        rowCount?: number;
        executionTimeMs?: number;
    };
    rows?: AgentRunnerJsonObject[];
    tables?: SqlBackedTableShape[];
}

type UserInfoWithEnvironment = UserInfo & { EnvironmentID?: string | null };
type ArtifactVersionWithAttributes = MJArtifactVersionEntity & {
    Attributes?: Array<{ StandardProperty?: string; Name?: string; Value?: string }>;
};

/**
 * Row shape returned by the `GetArtifactVersionsByID` stored query.
 * Joins vwArtifactVersions → vwArtifacts → vwArtifactTypes so one
 * round-trip gives us everything `gatherConversationArtifacts` needs.
 */
interface ArtifactVersionRow {
    VersionID: string;
    ArtifactID?: string;
    VersionNumber?: number;
    VersionName: string | null;
    VersionDescription?: string | null;
    ContentMode: 'File' | 'Text';
    FileID: string | null;
    Content: string | null;
    MimeType: string | null;
    ForceToolsOnly: boolean | null;
    ArtifactName: string;
    ArtifactDescription?: string | null;
    TypeName: string;
    ToolLibraryClass: string | null;
    DefaultDeliveryMode: 'Inline' | 'ToolsOnly' | null;
}

/**
 * Identifies an artifact (and the version) that a run created.
 */
export interface CreatedArtifactInfo {
    artifactId: string;
    versionId: string;
    versionNumber: number;
}

/**
 * Choose the artifact a run should be represented by.
 *
 * A FILE artifact wins over the payload artifact: the file is the deliverable the user asked for
 * (a .docx, a .pdf), while the payload artifact is a snapshot of the agent's internal state.
 * Callers surface this as a single "open the artifact" affordance, so a document-generating run
 * used to point at raw JSON. With several files, the first is the primary one.
 */
export function SelectPrimaryArtifact(
    fileArtifacts: readonly CreatedArtifactInfo[] | undefined,
    payloadArtifact: CreatedArtifactInfo | undefined
): CreatedArtifactInfo | undefined {
    return fileArtifacts?.[0] ?? payloadArtifact;
}

/** @deprecated Use {@link SelectPrimaryArtifact}. */
export function selectPrimaryArtifact(
    fileArtifacts: readonly CreatedArtifactInfo[] | undefined,
    payloadArtifact: CreatedArtifactInfo | undefined
): CreatedArtifactInfo | undefined {
    return SelectPrimaryArtifact(fileArtifacts, payloadArtifact);
}

/**
 * Builds the system message injected at index `0` of the target agent's `conversationMessages`
 * when a conversation is transferred via handoff.
 */
export function HandoffBriefMessage(sourceName: string, brief: string, reason?: string): string {
    const trimmedReason = reason?.trim();
    return [
        '<handoff_brief>',
        `${sourceName} transferred the conversation to you with this brief:`,
        brief.trim(),
        ...(trimmedReason ? [`Reason for transfer: ${trimmedReason}`] : []),
        `Fulfill the user's request directly using this brief without re-asking what the brief already covers.`,
        '</handoff_brief>',
    ].join('\n');
}

/**
 * Metadata describing a single handoff hop passed to {@link FollowHandoffsHooks}.
 */
export interface HandoffHopInfo {
    hopIndex: number;
    sourceAgent: MJAIAgentEntityExtended;
    sourceConversationDetailId: string;
    targetAgent: MJAIAgentEntityExtended;
    targetConversationDetailId: string;
    preset: MJAIAgentConfigurationEntity | null;
    presetSource: AgentPresetSource;
    handoff: AgentHandoffResult;
}

/**
 * Information about the run that just handed off, passed to `OnHopStart`.
 */
export interface HandoffPreviousRunInfo {
    agentResult: ExecuteAgentResult;
    conversationDetailId: string;
}

/**
 * Callbacks returned by `OnHopStart` for a handoff hop's execution.
 */
export interface HandoffHopCallbacks {
    onProgress?: AgentExecutionProgressCallback;
    onStreaming?: AgentExecutionStreamingCallback;
}

/**
 * Outcome recorded for a single handoff hop by {@link AgentRunner.FollowHandoffs}.
 */
export interface HandoffHopOutcome {
    hopIndex: number;
    targetAgent: MJAIAgentEntityExtended;
    targetConversationDetailId: string;
    preset: MJAIAgentConfigurationEntity | null;
    presetSource: AgentPresetSource;
    agentResult?: ExecuteAgentResult;
    artifactInfo?: CreatedArtifactInfo;
    error?: string;
}

/**
 * Lifecycle hooks for {@link AgentRunner.FollowHandoffs}.
 */
export interface FollowHandoffsHooks {
    OnHopStart?: (
        hop: HandoffHopInfo,
        previous: HandoffPreviousRunInfo
    ) => Promise<HandoffHopCallbacks | void> | HandoffHopCallbacks | void;
    OnHopEnd?: (hop: HandoffHopInfo, outcome: HandoffHopOutcome) => Promise<void> | void;
}

/**
 * Input options for {@link AgentRunner.FollowHandoffs}.
 */
export interface FollowHandoffsInput<C = object> {
    params: ExecuteAgentParams<C>;
    sourceResult: ExecuteAgentResult;
    conversationId: string;
    sourceConversationDetailId: string;
    createArtifacts?: boolean;
    hooks?: FollowHandoffsHooks;
    /**
     * The user who writes this run's conversation rows (the target reply row and any refusal notice
     * on the source row). Defaults to `params.contextUser`.
     */
    ConversationWriter?: UserInfo;
    /**
     * Optional pre-loaded server-authored source conversation detail entity for hop 0.
     */
    sourceConversationDetail?: MJConversationDetailEntityExtended;
}

/**
 * AgentRunner provides a thin wrapper for executing AI agents.
 * 
 * This class handles:
 * - Checking the agent's type exists
 * - Instantiating the agent's own class (CreateAgentInstance)
 * - Passing through to the agent's Execute method
 * 
 * @class AgentRunner
 * @example
 * ```typescript
 * const runner = new AgentRunner();
 * const result = await runner.RunAgent({
 *   agent: myAgent,
 *   conversationMessages: messages,
 *   contextUser: currentUser
 * });
 * ```
 */
export class AgentRunner {
    /**
     * The status and message the agent's reply detail ends with, from the run's result.
     *
     * A run the user stopped is not an error: its reply is marked Complete with a short "stopped"
     * message, so the chat shows a quiet end rather than a red failure, and the run row (Cancelled,
     * with its reason and the payload as it stood) carries the detail. Every other outcome keeps the
     * long-standing mapping: the run's message when it wrote one, else Completed or the error.
     */
    public static ResolveFinalDetailState(agentResult: ExecuteAgentResult): { Status: 'Complete' | 'Error'; Message: string } {
        const run = agentResult.agentRun;
        if (run?.Status === 'Cancelled') {
            const byUser = run.CancellationReason === 'User Request';
            return {
                Status: 'Complete',
                Message: byUser ? 'Stopped by user' : `Stopped: ${run.ErrorMessage || 'the run was cancelled'}`,
            };
        }
        if (run?.Status === 'Paused' || agentResult.paused) {
            return {
                Status: 'Complete',
                Message: FormatUserFacingPauseMessage(agentResult),
            };
        }
        return {
            Status: agentResult.success ? 'Complete' : 'Error',
            Message: run?.Message || (agentResult.success ? '✅ Completed' : run?.ErrorMessage || '❌ Failed'),
        };
    }

    /**
     * Why a conversation-detail `Save()` returned false, for an error or log line. The owner gate in
     * `MJConversationDetailEntityExtended` refuses a non-owner's write (e.g. the elevated System user
     * on a widget guest's conversation) and records the reason ONLY on `LatestResult` — it logs
     * nothing itself — so a caller that reports a fixed string loses it (MJ#4791).
     */
    private static saveFailureReason(entity: BaseEntity): string {
        return entity.LatestResult?.CompleteMessage?.trim() || 'no failure detail recorded';
    }

    /** Fallback artifact type for agent payloads when the agent declares no DefaultArtifactTypeID. */
    private static readonly JSON_ARTIFACT_TYPE_ID = 'ae674c7e-ea0d-49ea-89e4-0649f5eb20d4';

    /** Artifact type for structured research report payloads containing `{ report: { html } }`. */
    private static readonly RESEARCH_CONTENT_ARTIFACT_TYPE_ID = 'a7b8c9d0-e1f2-3a4b-5c6d-7e8f9a0b1c2d';

    /**
     * Max length of `MJ: Artifacts.Name` (`nvarchar(255)`).
     *
     * A directive's `name` is model output and routinely arrives as a full sentence. `BaseEntity.Validate`
     * enforces MaxLength, so an over-long title makes `Save()` return false — which used to abort the whole
     * artifact write and leave the deliverable reachable only through `AIAgentRun.FinalPayload`. Clamped
     * instead: a truncated title still names the artifact the user is looking at.
     */
    private static readonly ARTIFACT_NAME_MAX_LENGTH = 255;

    /** How long the end of a run waits for the generated conversation name before keeping the initial one. */
    private static readonly NAMING_WAIT_MS = 5000;

    private readonly _provider: IMetadataProvider;

    constructor(provider?: IMetadataProvider) {
        this._provider = provider ?? Metadata.Provider;
    }


    /**
     * Runs an AI agent with the specified parameters.
     * 
     * This method acts as a thin pass-through that:
     * 1. Checks the agent's type exists
     * 2. Instantiates the agent's own class via CreateAgentInstance
     * 3. Calls Execute on the agent instance and returns the result
     * 
     * @param {ExecuteAgentParams} params - Parameters for agent execution (same as BaseAgent.Execute)
     * @template C - The type of the agent's context as provided in the ExecuteAgentParams 
     * @template R - The type of the agent's result as returned in ExecuteAgentResult
     * @returns {Promise<ExecuteAgentResult<T>>} The execution result (same as BaseAgent.Execute)
     * 
     * @throws {Error} Throws if agent type loading fails or agent instantiation fails
     */
    public async RunAgent<C = object, R = AgentRunnerJsonObject>(params: ExecuteAgentParams<C>): Promise<ExecuteAgentResult<R>> {
        try {
            LogStatusEx({
                message: `AgentRunner: Starting execution for agent: ${params.agent.Name} (ID: ${params.agent.ID})`,
                verboseOnly: true,
                isVerboseEnabled: () => params.verbose === true || IsVerboseLoggingEnabled()
            });
            
            // Ensure AIEngine is configured
            await AIEngine.Instance.Config(false, params.contextUser);
            
            // Resolve effective TypeID and DriverClass along the BaseAgentID inheritance chain when derived
            const effectiveProps = typeof AIEngine.Instance.ResolveEffectiveAgentProperties === 'function'
                ? AIEngine.Instance.ResolveEffectiveAgentProperties(params.agent)
                : null;
            const effectiveTypeID = effectiveProps?.TypeID ?? params.agent.TypeID;

            // The agent must have a known type
            const agentType = AIEngine.Instance.AgentTypes.find(at => UUIDsEqual(at.ID, effectiveTypeID));
            if (!agentType) {
                throw new Error(`Agent type not found for ID: ${effectiveTypeID}`);
            }
            
            // The agent's own (or inherited) DriverClass, or the plain BaseAgent when neither declares one.
            // Never the agent type's DriverClass (a BaseAgentType key), and an unregistered key throws (#4112).
            const effectiveDriverClass = effectiveProps?.DriverClass?.trim() || params.agent.DriverClass?.trim() || 'BaseAgent';
            LogStatusEx({
                message: `AgentRunner: Using driver class: ${effectiveDriverClass}`,
                verboseOnly: true,
                isVerboseEnabled: () => params.verbose === true || IsVerboseLoggingEnabled()
            });
            const agentInstance = await CreateAgentInstance(params.agent);

            // Ensure caller params carries the shared AgentTreeBudget reference before any shallow
            // clone occurs in hydrateConversationArtifacts or Execute.
            if (!params.treeBudget) {
                params.treeBudget = CreateWorkflowBudget({
                    MaxTreeSteps: params.maxTreeSteps,
                    MaxTreeTokens: params.maxTreeTokens,
                    MaxTreeCost: params.maxTreeCost,
                    MaxTreeDurationMs: params.maxTreeDurationMs,
                    WorkflowMaxCostUsd: params.workflowMaxCostUsd,
                    WorkflowMaxDurationMs: params.workflowMaxDurationMs,
                    WorkflowStartedAtMs: params.workflowStartedAtMs,
                });
            } else {
                SynchronizeWorkflowBudget(params.treeBudget, {
                    MaxTreeSteps: params.maxTreeSteps,
                    MaxTreeTokens: params.maxTreeTokens,
                    MaxTreeCost: params.maxTreeCost,
                    MaxTreeDurationMs: params.maxTreeDurationMs,
                    WorkflowMaxCostUsd: params.workflowMaxCostUsd,
                    WorkflowMaxDurationMs: params.workflowMaxDurationMs,
                    WorkflowStartedAtMs: params.workflowStartedAtMs,
                });
            }

            // A conversation-linked run must see the conversation's artifacts no matter which
            // entry point the caller used. See hydrateConversationArtifacts for why.
            const runParams = await this.hydrateConversationArtifacts(params);
            runParams.treeBudget = params.treeBudget;

            // Execute the agent and return the result directly, threading the isolated provider.
            // Favor provider already in params (caller-supplied) over the instance-level provider.
            return await this.executeWithExperimentInterceptor<C, R>(
                agentInstance,
                params,
                runParams,
            );
            
        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : 'Unknown error occurred';
            LogError(`AgentRunner execution failed: ${errorMessage}`, undefined, error);
            
            // Re-throw the error since we can't create a proper ExecuteAgentResult without an agent run
            // BaseAgent.Execute will handle creating a proper error result with an agent run
            throw error;
        }
    }

    /**
     * Resolves an optional root AI canary experiment, applies any variant override onto a shallow
     * clone of `runParams`, propagates {@link AIExperimentContext} across async child calls, and
     * records exposure/completion telemetry without ever throwing on interceptor failures.
     */
    private async executeWithExperimentInterceptor<C, R>(
        agentInstance: Awaited<ReturnType<typeof CreateAgentInstance>>,
        callerParams: ExecuteAgentParams<C>,
        runParams: ExecuteAgentParams<C>,
    ): Promise<ExecuteAgentResult<R>> {
        const interceptor = AIExperimentInterceptorRegistry.Instance.Interceptor;
        const provider = runParams.provider || this._provider;
        if (!interceptor) {
            return await this.invokeAgentInstance<C, R>(agentInstance, callerParams, { ...runParams, provider });
        }

        const existingContext = AIExperimentContextManager.Instance.GetContext();
        const isSubAgentExecution =
            Boolean(runParams.parentRun) ||
            (runParams.parentDepth ?? 0) > 0 ||
            (runParams.parentAgentHierarchy?.length ?? 0) > 0;
        const hasExplicitCallerOverride =
            Boolean(runParams.override?.modelId?.trim()) ||
            Boolean(runParams.override?.vendorId?.trim()) ||
            Boolean(runParams.configurationId?.trim()) ||
            runParams.effortLevel !== undefined;
        const exclusion = DetermineExperimentOriginExclusion({
            HasActiveExperimentContext: existingContext !== undefined,
            TestRunId: runParams.testRunId,
            IsSubAgentExecution: isSubAgentExecution,
            HasExplicitCallerOverride: hasExplicitCallerOverride,
        });
        if (exclusion !== null) {
            if (existingContext === undefined) {
                const excludedContext: AIExperimentContext = {
                    EntryPoint: 'AgentRunner',
                    RootRunId: randomUUID(),
                    ParentRunId: runParams.parentRun?.ID,
                    TargetType: 'Agent',
                    TargetId: runParams.agent.ID,
                    Enrolled: false,
                    OriginExcludedReason: exclusion,
                    ConversationId: runParams.conversationId,
                    UserId: runParams.userId ?? runParams.contextUser?.ID,
                };
                return await AIExperimentContextManager.Instance.RunInContext(
                    excludedContext,
                    () => this.invokeAgentInstance<C, R>(agentInstance, callerParams, { ...runParams, provider }),
                );
            }
            return await this.invokeAgentInstance<C, R>(agentInstance, callerParams, { ...runParams, provider });
        }

        const invocationId = randomUUID();
        const rootRunId = randomUUID();
        const isSharedConversation = AgentAudienceAddsReader(runParams.Audience, runParams.contextUser?.ID);
        const decision = await this.safeResolveExperiment(interceptor, {
            EntryPoint: 'AgentRunner',
            TargetType: 'Agent',
            TargetId: runParams.agent.ID,
            RootRunId: rootRunId,
            InvocationId: invocationId,
            ContextUser: runParams.contextUser,
            Provider: provider,
            ConversationId: runParams.conversationId,
            IsSharedConversation: isSharedConversation,
            CompanyId: runParams.companyId,
        });

        const prepared = await this.prepareAgentExperimentExecution(
            { ...runParams, provider },
            provider,
            interceptor,
            decision,
            invocationId,
        );

        const context: AIExperimentContext = {
            EntryPoint: 'AgentRunner',
            RootRunId: rootRunId,
            TargetType: 'Agent',
            TargetId: runParams.agent.ID,
            SplitTestId: decision?.SplitTestId,
            SplitTestAssignmentId: decision?.SplitTestAssignmentId,
            SplitTestVariantId: decision?.SplitTestVariantId,
            ObservationId: decision?.ObservationId,
            InvocationId: decision?.InvocationId ?? invocationId,
            IsControl: prepared.IsControl,
            Enrolled: prepared.Enrolled,
            OriginExcludedReason: prepared.OriginExcludedReason,
            ConversationId: runParams.conversationId,
            UserId: runParams.userId ?? runParams.contextUser?.ID,
        };

        const startedAtMs = Date.now();
        return await AIExperimentContextManager.Instance.RunInContext(context, async () => {
            try {
                const result = await this.invokeAgentInstance<C, R>(agentInstance, callerParams, prepared.EffectiveParams);
                if (prepared.Enrolled && decision?.SplitTestId && decision.ObservationId) {
                    const outcome: AIExperimentExecutionOutcome =
                        result.agentRun?.Status === 'Cancelled'
                            ? 'Cancelled'
                            : result.success
                              ? 'Completed'
                              : 'Failed';
                    await this.safeCompleteExperimentObservation(interceptor, {
                        SplitTestId: decision.SplitTestId,
                        ObservationId: decision.ObservationId,
                        InvocationId: decision.InvocationId ?? invocationId,
                        Outcome: outcome,
                        ContextUser: runParams.contextUser,
                        Provider: provider,
                        AgentRunId: result.agentRun?.ID,
                        DurationMS: Math.max(0, Date.now() - startedAtMs),
                        CostUSD: typeof result.agentRun?.TotalCost === 'number' ? result.agentRun.TotalCost : undefined,
                        ResolvedModelId: prepared.EffectiveParams.override?.modelId,
                        ResolvedVendorId: prepared.EffectiveParams.override?.vendorId,
                        ErrorCode: result.success ? undefined : SanitizeExperimentErrorCode(result.errorMessage ?? result.agentRun?.ErrorMessage),
                    });
                }
                return result;
            } catch (error) {
                if (prepared.Enrolled && decision?.SplitTestId && decision.ObservationId) {
                    await this.safeCompleteExperimentObservation(interceptor, {
                        SplitTestId: decision.SplitTestId,
                        ObservationId: decision.ObservationId,
                        InvocationId: decision.InvocationId ?? invocationId,
                        Outcome: 'Failed',
                        ContextUser: runParams.contextUser,
                        Provider: provider,
                        DurationMS: Math.max(0, Date.now() - startedAtMs),
                        ResolvedModelId: prepared.EffectiveParams.override?.modelId,
                        ResolvedVendorId: prepared.EffectiveParams.override?.vendorId,
                        ErrorCode: SanitizeExperimentErrorCode(error instanceof Error ? error : String(error)),
                    });
                }
                throw error;
            }
        });
    }

    private async prepareAgentExperimentExecution<C>(
        baseParams: ExecuteAgentParams<C>,
        provider: IMetadataProvider | undefined,
        interceptor: IAIExperimentInterceptor,
        decision: AIExperimentRoutingDecision | null,
        invocationId: string,
    ): Promise<{
        EffectiveParams: ExecuteAgentParams<C>;
        Enrolled: boolean;
        IsControl: boolean | undefined;
        OriginExcludedReason: AIExperimentOriginExclusionReason | undefined;
    }> {
        if (!decision?.Enrolled || !decision.SplitTestId || !decision.ObservationId) {
            return {
                EffectiveParams: baseParams,
                Enrolled: false,
                IsControl: decision?.IsControl,
                OriginExcludedReason: decision?.OriginExcludedReason,
            };
        }

        const unsupported = decision.IsControl
            ? []
            : GetUnsupportedExperimentOverrides('AgentRunner', decision.Override);
        if (unsupported.length > 0) {
            LogError(
                `AgentRunner: refusing challenger enrollment for split test ${decision.SplitTestId} due to unsupported override field(s): ${unsupported.join(', ')}`,
            );
            await this.safeCompleteExperimentObservation(interceptor, {
                SplitTestId: decision.SplitTestId,
                ObservationId: decision.ObservationId,
                InvocationId: decision.InvocationId ?? invocationId,
                Outcome: 'Cancelled',
                ContextUser: baseParams.contextUser,
                Provider: provider,
                ErrorCode: AI_EXPERIMENT_UNSUPPORTED_OVERRIDE_ERROR_CODE,
            });
            return {
                EffectiveParams: baseParams,
                Enrolled: false,
                IsControl: true,
                OriginExcludedReason: 'NoActiveExperiment',
            };
        }

        const isChallenger = decision.IsControl !== true;
        if (decision.SplitTestAssignmentId && decision.SplitTestVariantId) {
            const exposure = await this.safeConfirmExperimentExposure(interceptor, {
                SplitTestId: decision.SplitTestId,
                SplitTestAssignmentId: decision.SplitTestAssignmentId,
                SplitTestVariantId: decision.SplitTestVariantId,
                ObservationId: decision.ObservationId,
                InvocationId: decision.InvocationId ?? invocationId,
                IsControl: !isChallenger,
                ContextUser: baseParams.contextUser,
                Provider: provider,
            });
            if (exposure?.KillSwitchTriggered) {
                return {
                    EffectiveParams: baseParams,
                    Enrolled: false,
                    IsControl: true,
                    OriginExcludedReason: 'KillSwitchActive',
                };
            }
            if (isChallenger && exposure?.Confirmed !== true) {
                return {
                    EffectiveParams: baseParams,
                    Enrolled: false,
                    IsControl: true,
                    OriginExcludedReason: 'InterceptorUnavailable',
                };
            }
        } else if (isChallenger) {
            return {
                EffectiveParams: baseParams,
                Enrolled: false,
                IsControl: true,
                OriginExcludedReason: 'InterceptorUnavailable',
            };
        }

        return {
            EffectiveParams: this.applyExperimentOverrideToAgentParams(baseParams, decision),
            Enrolled: true,
            IsControl: decision.IsControl,
            OriginExcludedReason: decision.OriginExcludedReason,
        };
    }

    private async invokeAgentInstance<C, R>(
        agentInstance: Awaited<ReturnType<typeof CreateAgentInstance>>,
        callerParams: ExecuteAgentParams<C>,
        effectiveParams: ExecuteAgentParams<C>,
    ): Promise<ExecuteAgentResult<R>> {
        try {
            return await agentInstance.Execute(effectiveParams) as ExecuteAgentResult<R>;
        } finally {
            if (agentInstance.TreeBudget) {
                callerParams.treeBudget = agentInstance.TreeBudget;
            }
        }
    }

    private applyExperimentOverrideToAgentParams<C>(
        params: ExecuteAgentParams<C>,
        decision: AIExperimentRoutingDecision | null,
    ): ExecuteAgentParams<C> {
        if (!decision?.Enrolled || !decision.Override) {
            return params;
        }
        const ov = decision.Override;
        const nextOverride = ov.ModelId || ov.VendorId
            ? {
                  ...(params.override ?? {}),
                  ...(ov.ModelId ? { modelId: ov.ModelId } : {}),
                  ...(ov.VendorId ? { vendorId: ov.VendorId } : {}),
              }
            : params.override;
        return {
            ...params,
            override: nextOverride,
            configurationId: ov.ConfigurationId ?? params.configurationId,
            effortLevel: ov.EffortLevel !== undefined ? ov.EffortLevel : params.effortLevel,
        };
    }

    private async safeResolveExperiment(
        interceptor: IAIExperimentInterceptor,
        request: Parameters<IAIExperimentInterceptor['ResolveAndReserve']>[0],
    ): Promise<AIExperimentRoutingDecision | null> {
        try {
            return await interceptor.ResolveAndReserve(request);
        } catch (err) {
            LogError(`AgentRunner: AI experiment ResolveAndReserve failed (continuing un-enrolled): ${err instanceof Error ? err.message : String(err)}`, undefined, err);
            return null;
        }
    }

    private async safeConfirmExperimentExposure(
        interceptor: IAIExperimentInterceptor,
        event: Parameters<IAIExperimentInterceptor['ConfirmExposure']>[0],
    ): Promise<AIExperimentExposureResult | null> {
        try {
            const result = await interceptor.ConfirmExposure(event);
            return result ? result : null;
        } catch (err) {
            LogError(`AgentRunner: AI experiment ConfirmExposure failed (continuing execution): ${err instanceof Error ? err.message : String(err)}`, undefined, err);
            return null;
        }
    }

    private async safeCompleteExperimentObservation(
        interceptor: IAIExperimentInterceptor,
        event: Parameters<IAIExperimentInterceptor['CompleteObservation']>[0],
    ): Promise<void> {
        try {
            await interceptor.CompleteObservation(event);
        } catch (err) {
            LogError(`AgentRunner: AI experiment CompleteObservation failed (continuing execution): ${err instanceof Error ? err.message : String(err)}`, undefined, err);
        }
    }

    /**
     * Creates the reply row for an agent's turn on the server: `Role` `AI`, In-Progress, '⏳ Starting...', marked with
     * `MarkServerAuthoredReply()` so the conversation detail gate accepts it. Only the server writes replies, so this is
     * the one place a reply row starts; pass the returned instance to {@link RunAgentInConversation} as
     * `agentResponseDetail` and the run writes its progress and result into it.
     *
     * @param args.conversationId The conversation the reply belongs to.
     * @param args.branchId The fork it sits on, the same as the message it answers; null or omitted is Main.
     * @param args.agentId The agent the reply is from; null for a status line no agent wrote (a workflow's).
     * @param args.contextUser Whom the row is written as: the person the reply is for. They must own the conversation
     *   or hold an `Edit` grant on it.
     * @param args.parentId The message the reply answers, when known.
     * @param args.testRunId A test run to link the row to.
     * @param args.provider The provider to write through; defaults to this runner's.
     * @param args.message The row's text, for a server-composed status line; defaults to '⏳ Starting...'.
     * @param args.status The row's status; defaults to In-Progress (a reply a run will fill).
     * @returns The saved row. Throws with the gate's reason when the save is refused.
     */
    public async CreateAgentReplyDetail(args: {
        conversationId: string;
        branchId?: string | null;
        agentId: string | null;
        contextUser: UserInfo;
        parentId?: string;
        testRunId?: string;
        provider?: IMetadataProvider;
        message?: string;
        status?: MJConversationDetailEntity['Status'];
    } & TurnSourceProvenance): Promise<MJConversationDetailEntityExtended> {
        const md = args.provider || this._provider;
        const reply = await md.GetEntityObject<MJConversationDetailEntityExtended>('MJ: Conversation Details', args.contextUser);
        reply.MarkServerAuthoredReply();
        reply.ConversationID = args.conversationId;
        reply.BranchID = args.branchId ?? null;
        reply.Message = args.message ?? '⏳ Starting...';
        reply.Role = 'AI';
        reply.Status = args.status ?? 'In-Progress';
        reply.HiddenToUser = false;
        reply.AgentID = args.agentId;
        if (args.parentId) reply.ParentID = args.parentId;
        if (args.testRunId) reply.TestRunID = args.testRunId; // test execution traceability
        StampConversationDetailSourceProvenance(reply, args.isUntrustedExternal ? { ...args, untrustedExternalRole: 'reply' } : args);
        if (!(await reply.Save())) {
            throw new Error(`Failed to create agent response conversation detail: ${AgentRunner.saveFailureReason(reply)}`);
        }
        return reply;
    }

    /**
     * Runs an AI agent within a conversation context, handling conversation and artifact management.
     *
     * This method provides a complete workflow for running agents in conversations:
     * 1. Creates or uses existing conversation
     * 2. Creates conversation detail record for the user message
     * 3. Executes the agent
     * 4. Creates artifacts from the agent's payload (if configured)
     * 5. Links artifacts to the conversation detail
     *
     * @param params - Core agent execution parameters
     * @param options - Conversation-specific options
     * @returns Promise containing the agent execution result and conversation/artifact metadata
     *
     * @example
     * ```typescript
     * const runner = new AgentRunner();
     * const result = await runner.RunAgentInConversation({
     *   agent: myAgent,
     *   conversationMessages: messages,
     *   contextUser: currentUser
     * }, {
     *   conversationId: existingConvoId,  // Optional - creates new if not provided
     *   userMessage: 'User query text',
     *   createArtifacts: true
     * });
     * ```
     */
    public async RunAgentInConversation<C = object, R = AgentRunnerJsonObject>(
        params: ExecuteAgentParams<C>,
        options: {
            /** Optional existing conversation ID. If not provided, a new conversation will be created */
            conversationId?: string;
            /** Optional existing conversation detail ID. If provided, skips conversation/detail creation */
            conversationDetailId?: string;
            /**
             * The reply row the caller already created on the server for this run, with
             * {@link CreateAgentReplyDetail}. The run's progress and result are written into this instance, so the
             * writes carry its server-authored marker and its context user. Wins over `conversationDetailId`.
             */
            agentResponseDetail?: MJConversationDetailEntityExtended;
            /** The user's message text for this conversation turn (required if conversationDetailId not provided) */
            userMessage?: string;
            /** Whether to create artifacts from the agent's payload (default: true) */
            createArtifacts?: boolean;
            /** Optional source artifact ID for versioning (agent continuity/refinement) */
            sourceArtifactId?: string;
            /** Optional conversation name (only used when creating new conversation) */
            conversationName?: string;
            /** Optional test run ID to link conversation and details to (for test execution traceability) */
            testRunId?: string;
            /**
             * The user who writes this run's conversation rows: the conversation, the user's message and the agent's
             * reply. Defaults to `params.contextUser`. A caller that runs the agent under an elevated principal on
             * someone else's behalf (a public widget guest runs as the system user) names the conversation's owner
             * here, because only the owner or a grantee may write a conversation's messages; the run's own records
             * (run, steps, prompt runs, artifacts) are still written as `params.contextUser`.
             */
            ConversationWriter?: UserInfo;
            /**
             * Whether intermediate step progress messages are persisted to `MJ: Conversation Details.Message`.
             * Defaults to `true` for standard chat. When `false`, intermediate step progress is streamed only via the
             * `onProgress` callback / ephemeral status publisher (and a newly created placeholder row starts with an
             * empty `Message` instead of `'⏳ Starting...'`), keeping anchored comment threads free of noisy
             * step-by-step status updates. The final completed or error response is still persisted once cleanly.
             */
            persistProgressToDetail?: boolean;
        } & TurnSourceProvenance
    ): Promise<{
        /** The agent execution result */
        agentResult: ExecuteAgentResult<R>;
        /** The conversation ID (created or existing) */
        conversationId: string;
        /** The conversation detail ID for the user message */
        userMessageDetailId: string;
        /** The conversation detail ID for the agent response (only present if server created it) */
        agentResponseDetailId?: string;
        /**
         * The artifact to show for this response, if one was created.
         *
         * A FILE artifact wins over the payload artifact when both exist: the file is the
         * deliverable the user asked for (a .docx, a .pdf), whereas the payload artifact is a
         * snapshot of the agent's internal state. Callers that surface a single "open the
         * artifact" affordance — MJ Explorer, the Slack/Teams bridge — were previously handed the
         * payload artifact even when the run's whole point was the file.
         */
        artifactInfo?: CreatedArtifactInfo;
        /** Populated when payload artifact persistence failed permanently after retries. */
        artifactCreationError?: string;
    }> {
        const md = params.provider || this._provider;
        const contextUser = params.contextUser;

        if (!contextUser) {
            throw new Error('contextUser is required for RunAgentInConversation');
        }
        const conversationWriter = options.ConversationWriter ?? contextUser;
        const persistProgressToDetail = options.persistProgressToDetail !== false;

        let agentResponseDetail: MJConversationDetailEntityExtended | undefined;
        let saveGeneratedName: (() => Promise<void>) | undefined;
        // Declared outside try so both the normal final-status update and the error-status catch
        // path can stop queued progress writes and await any in-flight save before writing final status.
        let agentExecutionCompleted = false;
        let progressSaves: Promise<void> = Promise.resolve();
        let pendingProgressMessage: string | null = null;
        let progressSaveInFlight = false;

        try {
            let conversationId: string;
            let userMessageDetailId: string;
            let agentResponseDetailId: string | undefined;
            let isNewConversation = false;

            if (options.agentResponseDetail) {
                // The server created the reply row for this run (RunAIAgentFromConversationDetail): write into it.
                agentResponseDetail = options.agentResponseDetail;
                agentResponseDetailId = agentResponseDetail.ID;
                conversationId = options.conversationId || agentResponseDetail.ConversationID;
                userMessageDetailId = agentResponseDetail.ParentID || agentResponseDetailId;
            } else if (options.conversationDetailId) {
                // A caller-supplied detail ID (the legacy RunAIAgent(conversationDetailId=...) shape). The row was not
                // created for this run, so it is loaded unmarked (no MarkServerAuthoredReply), and the conversation
                // detail gate's reply rule refuses the final save (step 5 changes Message and Status) for every user,
                // the system user included. So a caller-supplied detail ID cannot receive the final reply: the run
                // fails at step 5. Only the server-created reply path (options.agentResponseDetail, or the branch
                // below that creates the reply via CreateAgentReplyDetail) completes.
                agentResponseDetailId = options.conversationDetailId;

                // LATENCY OPTIMIZATION (Opt #2): When conversationId is pre-resolved by the caller
                // (e.g., the resolver already loaded the ConversationDetail to build history), we
                // skip the redundant DB load that was ONLY needed to extract ConversationID.
                //
                // We still must load the ConversationDetail entity object because it serves double
                // duty: (a) progress callback updates its Message field during execution, and
                // (b) step 5 sets the final Status/Message/ResponseForm after the agent completes.
                // What we save here is the serial dependency: previously we had to wait for the
                // Load to complete before we even knew conversationId. Now we know conversationId
                // immediately and can resolve the entity object's load in parallel with other setup.
                if (options.conversationId) {
                    conversationId = options.conversationId;
                    LogStatus(`Using pre-resolved conversation ${conversationId} and agent response detail ${agentResponseDetailId}`);
                } else {
                    // Fallback for callers that don't provide conversationId (backward compatibility).
                    // This path still works but incurs the extra DB round-trip to extract conversationId.
                    const tempDetail = await md.GetEntityObject<MJConversationDetailEntity>(
                        'MJ: Conversation Details',
                        conversationWriter
                    );
                    if (await tempDetail.Load(agentResponseDetailId)) {
                        conversationId = tempDetail.ConversationID;
                        LogStatus(`Using existing conversation ${conversationId} and agent response detail ${agentResponseDetailId}`);
                    } else {
                        throw new Error(`Failed to load conversation detail ${agentResponseDetailId}`);
                    }
                }

                // Load the entity object for progress updates and final status Save at step 5.
                // This is needed regardless of whether conversationId was pre-resolved.
                agentResponseDetail = await md.GetEntityObject<MJConversationDetailEntityExtended>(
                    'MJ: Conversation Details',
                    conversationWriter
                );
                if (!await agentResponseDetail.Load(agentResponseDetailId)) {
                    throw new Error(`Failed to load conversation detail entity for status updates: ${agentResponseDetailId}`);
                }

                userMessageDetailId = agentResponseDetailId; // For backward compatibility
            } else {
                // Server creates BOTH user message and agent response details
                if (!options.userMessage) {
                    throw new Error('userMessage is required when conversationDetailId is not provided');
                }

                // Step 1: Get or create conversation
                conversationId = options.conversationId || '';

                if (!conversationId) {
                    isNewConversation = true;
                    LogStatus('Creating new conversation');
                    const conversation = await md.GetEntityObject<MJConversationEntity>(
                        'MJ: Conversations',
                        conversationWriter
                    );

                    // Save immediately with provided name or fallback so agent execution does not block
                    // on the ~1,000ms "Name Conversation" LLM call. When no name was provided, fire
                    // generateConversationName in parallel with RunAgent and save the generated name
                    // after the run's own writes (in the finally below), before returning.
                    const initialConversationName = options.conversationName || `Chat with ${params.agent.Name}`;
                    conversation.Name = initialConversationName;
                    conversation.Description = '';
                    conversation.UserID = params.userId || conversationWriter.ID;
                    conversation.Status = 'Available';
                    conversation.DataContextID = null; // Can be set by caller if needed

                    // Link to test run if provided (for test execution traceability)
                    if (options.testRunId) {
                        conversation.TestRunID = options.testRunId;
                    }

                    if (!(await conversation.Save())) {
                        throw new Error('Failed to create conversation');
                    }

                    conversationId = conversation.ID;
                    LogStatus(`Created conversation ${conversationId}: ${initialConversationName}`);

                    if (!options.conversationName && options.userMessage) {
                        saveGeneratedName = this.startConversationNaming(conversation, options.userMessage, contextUser, md, params);
                    }
                }

                // Step 2: Create conversation detail for user message
                LogStatus('Creating conversation detail for user message');
                const userMessageDetail = await md.GetEntityObject<MJConversationDetailEntityExtended>(
                    'MJ: Conversation Details',
                    conversationWriter
                );

                userMessageDetail.ConversationID = conversationId;
                userMessageDetail.Message = options.userMessage;
                userMessageDetail.Role = 'User';
                userMessageDetail.UserID = conversationWriter.ID;
                userMessageDetail.HiddenToUser = false;
                userMessageDetail.BranchID = params.ConversationBranchID ?? null;

                if (options.testRunId) userMessageDetail.TestRunID = options.testRunId;
                StampConversationDetailSourceProvenance(userMessageDetail, { ...options, isUntrustedExternal: Boolean(options.isUntrustedExternal || IsUntrustedExternalSenderRun(params)) });

                if (!(await userMessageDetail.Save())) {
                    throw new Error(`Failed to create user message conversation detail: ${AgentRunner.saveFailureReason(userMessageDetail)}`);
                }

                userMessageDetailId = userMessageDetail.ID;
                LogStatus(`Created user message detail ${userMessageDetailId}`);

                // Step 3: Create conversation detail for agent response
                LogStatus('Creating conversation detail for agent response');
                agentResponseDetail = await this.CreateAgentReplyDetail({
                    conversationId, branchId: params.ConversationBranchID ?? null, agentId: params.agent.ID,
                    contextUser: conversationWriter, parentId: userMessageDetailId, testRunId: options.testRunId,
                    provider: md, sourceTypeId: options.sourceTypeId, sourceEntityId: options.sourceEntityId, sourceRecordId: options.sourceRecordId, isUntrustedExternal: Boolean(options.isUntrustedExternal || IsUntrustedExternalSenderRun(params)),
                    ...(persistProgressToDetail ? {} : { message: '' }),
                });
                agentResponseDetailId = agentResponseDetail.ID;
                LogStatus(`Created agent response detail ${agentResponseDetailId}`);
            }

            // Step 4: Execute the agent with conversation context
            LogStatus(`Executing agent ${params.agent.Name} in conversation context`);

            // Progress saves run one at a time in the background and coalesce intermediate messages
            // while a Save() is in flight, so the agent loop never blocks on DB progress writes.
            // Both updateDetail() and the error catch path await progressSaves before writing final
            // status. EnsureSaveComplete() alone is not enough: it resolves on the entity's 'save'
            // event, which BaseEntity raises before the save finishes committing, so a progress save
            // can still be in flight when the final update calls Save().
            const scheduleProgressSave = (detail: MJConversationDetailEntityExtended, message: string): void => {
                pendingProgressMessage = message;
                if (progressSaveInFlight) {
                    return;
                }
                progressSaveInFlight = true;
                progressSaves = (async () => {
                    try {
                        while (!agentExecutionCompleted && pendingProgressMessage !== null) {
                            const nextMessage = pendingProgressMessage;
                            pendingProgressMessage = null;
                            try {
                                detail.Message = nextMessage;
                                if (!(await detail.Save())) {
                                    LogError(`Failed to save agent response detail progress update: ${AgentRunner.saveFailureReason(detail)}`);
                                }
                            } catch (error) {
                                // A failed progress save must not break the chain the final update awaits
                                LogError(`Failed to save agent response detail progress update: ${error}`, undefined, error);
                            }
                        }
                    } finally {
                        progressSaveInFlight = false;
                        pendingProgressMessage = null;
                    }
                })();
            };

            // Wrap progress callback to emit live updates immediately and persist progress asynchronously
            const originalOnProgress = params.onProgress;
            const wrappedOnProgress: AgentExecutionProgressCallback | undefined = agentResponseDetail && persistProgressToDetail
                ? async (progress: Parameters<AgentExecutionProgressCallback>[0]) => {
                    // Emit live WebSocket/PubSub progress immediately without waiting on DB writes
                    if (originalOnProgress) {
                        await originalOnProgress(progress);
                    }

                    // Skip DB save if agent already completed - prevents race condition
                    // where late progress overwrites final Status='Complete'
                    if (agentExecutionCompleted) {
                        return;
                    }

                    // Queue coalesced background DB progress write without blocking agent execution
                    if (agentResponseDetail && progress.message) {
                        scheduleProgressSave(agentResponseDetail, progress.message);
                    }
                }
                : originalOnProgress;

            // The run reads the branch the caller named, else the branch its reply row carries. Undefined is Main.
            const runBranchId = params.ConversationBranchID ?? agentResponseDetail?.BranchID ?? undefined;

            // Gather all artifacts on the run's branch path of this conversation for the ArtifactToolManager.
            // Per design doc Section 8.8: in the in-conversation flow, "the agent continues
            // the conversation with the artifact already available." This means ALL artifacts
            // on that path (both agent-produced Output and user-attached Input) should
            // be available to the agent via artifact tools.
            // Brand-new conversations created right above have zero prior artifacts, so skip the 3 DB queries.
            const inputArtifacts = isNewConversation
                ? []
                : await this.gatherConversationArtifacts(conversationId, contextUser, params.ConversationHistoryFrom, runBranchId, params.provider);

            const turnProvenance = ApplyTurnSourceProvenanceToRun(params.conversationMessages, options);
            const modifiedParams: ExecuteAgentParams<C> = {
                ...params,
                conversationMessages: turnProvenance.messages,
                // First-class conversationId gates the cross-turn context features
                // (persistent summary compaction + history retrieval tools) in BaseAgent.
                // data.conversationId stays populated as well — prompt templates and agent
                // context consumers read it from the data bag.
                conversationId,
                data: { ...params.data, conversationId, ...turnProvenance.dataFields },
                // Always set — [] records "scanned and found none" so hydrateConversationArtifacts skips
                // re-scanning (BaseAgent checks `inputArtifacts?.length`, so [] and undefined behave identically).
                inputArtifacts,
                ...(isNewConversation ? { isNewConversation: true } : {}),
                conversationDetailId: agentResponseDetailId,
                ...(runBranchId !== undefined ? { ConversationBranchID: runBranchId } : {}),
                onProgress: wrappedOnProgress
            };

            // Returning-visitor memory (RV3): for a public web-widget guest with remembering on, derive the
            // memory scope from THIS conversation's resolved identity / prior-conversation chain so the
            // existing note injection surfaces the recap a prior session left. Returns immediately (no DB
            // read) for every ordinary agent run — see the ReturningVisitorContext hot-path guard in the method.
            await this.applyReturningVisitorMemoryScope(modifiedParams, conversationId, contextUser, md);

            const agentResult = await this.RunAgent<C, R>(modifiedParams);

            // Mark execution as completed to stop any queued progress saves
            agentExecutionCompleted = true;
            pendingProgressMessage = null;

            // LATENCY OPTIMIZATION (Opt #5): Steps 5, 6, and 7 are now parallelized.
            //
            // Previously these ran sequentially: save final status → process artifacts → save media.
            // This added their individual latencies together (~130ms for steps 6+7, plus ~80ms for
            // step 5's EnsureSaveComplete + Load + Save cycle).
            //
            // These operations are safe to parallelize because:
            // - Step 5 (status update) writes to the ConversationDetail record (Status, Message fields)
            // - Step 6 (artifacts) creates new Artifact/ArtifactVersion records and a junction record
            //   linking to the ConversationDetail — it only needs the agentResponseDetailId (string),
            //   not the entity object, and doesn't read/write the same fields as step 5
            // - Step 7 (media) creates new AIAgentRunMedia and ConversationDetailAttachment records —
            //   entirely separate from steps 5 and 6
            //
            // IMPORTANT: All user-visible writes MUST complete before the resolver publishes the
            // 'complete' event, because the client reloads all conversation data from the DB when
            // it receives that event. If any write hasn't flushed yet, the client would see stale
            // data. They run SEQUENTIALLY (not in parallel) — see the dispatch note below.
            // Exception: internal 'System Only' payload-only artifacts (not user-visible) are
            // deliberately deferred asynchronously after user-visible writes settle so they never
            // block completion, and leave `artifactInfo` undefined so no client artifact notification
            // is sent for an internal payload record.

            // Step 5: Update agent response detail with final result.
            const updateDetail = async () => {
                if (agentResponseDetail && agentResponseDetailId) {
                    // Wait for every queued progress save (none can be added: the flag is set),
                    // then for any other save still in flight on this entity
                    await progressSaves;
                    await agentResponseDetail.EnsureSaveComplete();
                    // No reload first, for latency. Save sends every loaded column, so a pin (SavePinState) or
                    // rating written to this row between the last progress save and this one is overwritten.
                    // The progress saves already have that window; the reload only rescued a late pin.

                    LogStatus('Updating agent response detail with final result');

                    const finalState = AgentRunner.ResolveFinalDetailState(agentResult);
                    agentResponseDetail.Message = finalState.Message;
                    agentResponseDetail.Status = finalState.Status;

                    // Set response form and command fields
                    if (agentResult.responseForm) {
                        agentResponseDetail.ResponseForm = JSON.stringify(agentResult.responseForm);
                    }
                    if (agentResult.actionableCommands && agentResult.actionableCommands.length > 0) {
                        agentResponseDetail.ActionableCommands = JSON.stringify(agentResult.actionableCommands);
                    }
                    if (agentResult.automaticCommands && agentResult.automaticCommands.length > 0) {
                        agentResponseDetail.AutomaticCommands = JSON.stringify(agentResult.automaticCommands);
                    }

                    const saved = await agentResponseDetail.Save();
                    if (!saved) {
                        const reason = AgentRunner.saveFailureReason(agentResponseDetail);
                        LogError(`Failed to save agent response detail ${agentResponseDetailId} with final status: ${reason}`);
                        // The reply never reached the conversation, so the caller must not report success: a chat
                        // client waiting for this row to complete would otherwise wait forever.
                        throw new Error(`The agent's reply could not be saved: ${reason}`);
                    }
                    LogStatus(`Updated agent response detail ${agentResponseDetailId} with final status: ${agentResponseDetail.Status}`);
                }
            };

            // A 'suppress' directive is a per-STEP instruction about everything the step would
            // persist as an artifact — the payload artifact, the artifacts wrapping generated files,
            // and the ones wrapping generated media. Honoring it for the payload alone left a
            // suppressed step still producing artifact cards in chat, contradicting the documented
            // contract ("create or version nothing for this step"). Audit rows are NOT suppressed:
            // AIAgentRunMedia still records every byte the run produced, since suppression is about
            // what the user is shown, not about lineage.
            const suppressArtifacts = agentResult.artifactDirective?.behavior === 'suppress';

            // Step 6: Process artifacts if requested and agent succeeded.
            let artifactCreationError: string | undefined;
            const processArtifacts = async (captureFailure: boolean = true) => {
                const shouldCreateArtifacts = options.createArtifacts !== false; // Default true
                if (shouldCreateArtifacts && agentResult.success && agentResult.payload) {
                    return this.ProcessAgentArtifacts(
                        agentResult,
                        agentResponseDetailId!,
                        options.sourceArtifactId,
                        contextUser,
                        md,
                        captureFailure ? (errMsg: string) => { artifactCreationError = errMsg; } : undefined
                    );
                }
                return undefined;
            };

            // Step 6b: Process file artifacts produced by file-generation actions.
            //
            // The created artifacts are RETURNED, not discarded: a file artifact is the
            // deliverable the user asked for, so it is what `artifactInfo` should point at.
            // Previously only the payload artifact was reported, which meant a run whose whole
            // purpose was to produce a .docx or .pdf handed callers a link to the agent's
            // internal state instead — MJ Explorer and the Slack/Teams bridge both surface
            // `artifactInfo` as "open the artifact".
            const processFileArtifacts = async (): Promise<CreatedArtifactInfo[]> => {
                if (suppressArtifacts && agentResult.fileOutputs?.length) {
                    LogStatus(`Skipping ${agentResult.fileOutputs.length} file artifact(s) - the agent suppressed artifacts for this step`);
                    return [];
                }
                if (agentResult.success && agentResponseDetailId && agentResult.fileOutputs?.length) {
                    const effectiveFileProps =
                        typeof AIEngine.Instance?.ResolveEffectiveAgentProperties === 'function'
                            ? AIEngine.Instance.ResolveEffectiveAgentProperties(params.agent)
                            : null;
                    return this.ProcessFileArtifacts(
                        agentResult.fileOutputs,
                        agentResponseDetailId,
                        contextUser,
                        agentResult.resolvedStorageAccountId,
                        md,
                        effectiveFileProps?.AcceptUnregisteredFiles ?? params.agent.AcceptUnregisteredFiles
                    );
                }
                return [];
            };

            // Step 6c: Link any governed collaborative artifacts touched/created mid-run
            // (Docs, Sheets, Slides created via workspace tools or CoreActions) so the
            // conversation message shows artifact cards even when `payload` is empty.
            const processTouchedArtifacts = async (): Promise<CreatedArtifactInfo[]> => {
                if (suppressArtifacts || !agentResult.success || !agentResponseDetailId || !agentResult.touchedArtifacts?.length) {
                    return [];
                }
                const rv = RunView.FromMetadataProvider(md);
                const existingLinksRes = await rv.RunView<{ ArtifactVersionID?: string | null }>(
                    {
                        EntityName: 'MJ: Conversation Detail Artifacts',
                        ExtraFilter: `ConversationDetailID='${EscapeSQLString(agentResponseDetailId)}'`,
                        Fields: ['ArtifactVersionID'],
                        MaxRows: 100,
                        SkipTotalRowCount: true,
                        ResultType: 'simple'
                    },
                    contextUser
                );
                const linkedVersionIds = new Set<string>(
                    (existingLinksRes.Success && existingLinksRes.Results ? existingLinksRes.Results : [])
                        .map(r => (r.ArtifactVersionID ?? '').trim().toLowerCase())
                        .filter(Boolean)
                );

                const linked: CreatedArtifactInfo[] = [];
                for (const touched of agentResult.touchedArtifacts) {
                    let versionId = (touched.ArtifactVersionID ?? '').trim();
                    let versionNumber = touched.VersionNumber ?? 1;
                    if (!versionId) {
                        const latestVer = await rv.RunView<{ ID: string; VersionNumber?: number | null }>(
                            {
                                EntityName: 'MJ: Artifact Versions',
                                ExtraFilter: `ArtifactID='${EscapeSQLString(touched.ArtifactID)}'`,
                                OrderBy: 'VersionNumber DESC',
                                Fields: ['ID', 'VersionNumber'],
                                MaxRows: 1,
                                SkipTotalRowCount: true,
                                ResultType: 'simple'
                            },
                            contextUser
                        );
                        if (latestVer.Success && latestVer.Results?.length) {
                            versionId = latestVer.Results[0].ID;
                            versionNumber = latestVer.Results[0].VersionNumber ?? versionNumber;
                        }
                    }
                    if (!versionId) continue;
                    if (!linkedVersionIds.has(versionId.toLowerCase())) {
                        const junction = await md.GetEntityObject<MJConversationDetailArtifactEntity>(
                            'MJ: Conversation Detail Artifacts',
                            contextUser
                        );
                        junction.ConversationDetailID = agentResponseDetailId;
                        junction.ArtifactVersionID = versionId;
                        junction.Direction = 'Output';
                        try {
                            await SaveEntityWithTransientRetry(junction, 'Failed to link touched workspace artifact', {
                                OperationLabel: `link touched artifact ${touched.ArtifactID} version ${versionId} to conversation detail ${agentResponseDetailId}`,
                            });
                            linkedVersionIds.add(versionId.toLowerCase());
                        } catch (linkError) {
                            const msg = linkError instanceof Error ? linkError.message : String(linkError);
                            LogError(
                                `Failed to link touched artifact ${touched.ArtifactID} (version=${versionId}, ` +
                                `conversationId=${conversationId}, conversationDetailId=${agentResponseDetailId}, ` +
                                `agentRunId=${agentResult.agentRun?.ID ?? 'none'}): ${msg}`,
                                undefined,
                                linkError
                            );
                        }
                    }
                    linked.push({
                        artifactId: touched.ArtifactID,
                        versionId,
                        versionNumber
                    });
                }
                return linked;
            };

            // Step 7: Save media outputs to AIAgentRunMedia (audit) and create artifacts (display)
            const saveMedia = async () => {
                if (agentResult.mediaOutputs && agentResult.mediaOutputs.length > 0) {
                    const mediaToSave = agentResult.mediaOutputs;
                    LogStatus(`Processing ${mediaToSave.length} media output(s)`);

                    // Save to AIAgentRunMedia for permanent audit/lineage storage
                    const ids = await this.SaveAgentRunMedia(
                        agentResult.agentRun.ID,
                        mediaToSave,
                        contextUser,
                        md,
                        agentResult.resolvedStorageAccountId
                    );

                    // Create Artifact + ArtifactVersion + ConversationDetailArtifact for each
                    // media output so the chat UI renders them as artifact cards. This replaces
                    // the old CreateConversationMediaAttachments path which wrote to the deprecated
                    // ConversationDetailAttachment table (the server hook then auto-paired to an
                    // artifact). Writing artifacts directly removes the deprecated-entity dependency
                    // and the redundant dual-write. Uses the same createArtifactWithVersion helper
                    // that ProcessFileArtifacts uses, keeping artifact creation logic in one place.
                    //
                    // Suppress standalone artifacts for media already embedded in the report
                    // payload (e.g. the research agent inlines its infographic as a base64 <img>
                    // in report.html). Without this, the same image surfaces twice — once inside
                    // the report and once as its own artifact card. Media NOT found in the payload
                    // (e.g. Sage → Generate Image, where the image IS the deliverable) still gets a
                    // standalone artifact. Note: SaveAgentRunMedia above is intentionally run over
                    // the FULL list — the bytes are always retained for audit/lineage regardless.
                    const payloadStr = agentResult.payload ? JSON.stringify(agentResult.payload) : '';
                    const mediaForArtifacts = payloadStr
                        ? mediaToSave.filter(m => !this.isMediaEmbeddedInPayload(m, payloadStr))
                        : mediaToSave;

                    if (suppressArtifacts && mediaForArtifacts.length > 0) {
                        LogStatus(`Skipping ${mediaForArtifacts.length} media artifact(s) - the agent suppressed artifacts for this step (the media itself is still recorded on the run)`);
                    } else if (agentResponseDetailId && mediaForArtifacts.length > 0) {
                        await this.CreateMediaArtifacts(
                            agentResponseDetailId,
                            mediaForArtifacts,
                            contextUser,
                            md,
                            agentResult.resolvedStorageAccountId
                        );
                    }
                    return ids;
                }
                return [];
            };

            // Run these post-execution DB writes SEQUENTIALLY, not concurrently. They all mutate
            // entities through the same request-scoped provider/connection, and the file/media path
            // (createArtifactWithVersion) wraps its writes in an explicit BeginTransaction/Commit on
            // that shared connection. Running them in parallel let the media transaction interleave
            // with the report path's artifact + ConversationDetailArtifact saves, so the report's
            // junction Save intermittently failed — the throw was swallowed and the report artifact
            // was left orphaned (no conversation-detail link), surfacing in chat as "only the image,
            // no report." Sequential execution removes the interleave; all writes still complete
            // before we return, so the resolver's 'complete' event still guarantees the client sees
            // every write.
            //
            // A failed reply save (step 5) into the reply row created for this run does NOT skip steps 6-7. AgentRunner is the only writer of
            // AIAgentRunMedia and nothing retries, so skipping them would leave the run Completed with no
            // artifact linked and its media bytes lost. Instead the step-5 error is held, steps 6, 6b and 7
            // each run (one's rejection must not skip the next, and ProcessAgentArtifacts can reject outside
            // its own try/catch), and the step-5 error is thrown last, so the run still fails with its reason.
            let replySaveError: Error | undefined;
            try {
                await updateDetail();
            } catch (error) {
                replySaveError = error instanceof Error ? error : new Error(String(error));
            }
            if (replySaveError) {
                const runDespiteFailedReply = async (stepName: string, step: () => Promise<CreatedArtifactInfo | CreatedArtifactInfo[] | string[] | void>): Promise<void> => {
                    try {
                        await step();
                    } catch (stepError) {
                        const stepMessage = stepError instanceof Error ? stepError.message : String(stepError);
                        LogError(`${stepName} failed for agent run ${agentResult.agentRun?.ID} (reply detail ${agentResponseDetailId}) after its reply could not be saved: ${stepMessage}`, undefined, stepError);
                    }
                };
                if (options.conversationDetailId && !options.agentResponseDetail) {
                    // A caller-supplied row (not created for this run) that the gate refused: link nothing to it, since
                    // that would write into a conversation the gate kept this run out of, as the run user. The media
                    // bytes belong to the run (AIAgentRunMedia), so only those are kept.
                    await runDespiteFailedReply('Step 7 (media audit)', async () => {
                        if (agentResult.mediaOutputs?.length) {
                            await this.SaveAgentRunMedia(agentResult.agentRun.ID, agentResult.mediaOutputs, contextUser, md);
                        }
                    });
                } else {
                    await runDespiteFailedReply('Step 6 (payload artifacts)', processArtifacts);
                    await runDespiteFailedReply('Step 6b (file artifacts)', processFileArtifacts);
                    await runDespiteFailedReply('Step 6c (touched workspace artifacts)', processTouchedArtifacts);
                    await runDespiteFailedReply('Step 7 (media)', saveMedia);
                }
                throw replySaveError;
            }
            const deferSystemOnlyPayloadArtifact = await this.shouldDeferSystemOnlyPayloadArtifact(
                params.agent,
                agentResult,
                contextUser
            );
            let payloadArtifact: CreatedArtifactInfo | undefined;
            if (!deferSystemOnlyPayloadArtifact) {
                payloadArtifact = await processArtifacts(true);
                if (artifactCreationError && agentResponseDetail && !agentResponseDetail.Error) {
                    await RecordArtifactFailureOnDetail(
                        agentResponseDetail,
                        artifactCreationError,
                        conversationId,
                        agentResult.agentRun?.ID
                    );
                }
            }
            const fileArtifacts = await processFileArtifacts();
            const touchedArtifacts = await processTouchedArtifacts();
            await saveMedia();

            if (deferSystemOnlyPayloadArtifact) {
                // Persist internal 'System Only' payload artifacts asynchronously AFTER all
                // user-visible artifact/media transactions have finished so they never interleave
                // on the DB connection and never block the user-facing completion event.
                void processArtifacts(false).catch((artifactError) => {
                    const msg = artifactError instanceof Error ? artifactError.message : String(artifactError);
                    LogError(`Deferred System Only payload artifact persistence failed for agent run ${agentResult.agentRun?.ID}: ${msg}`, undefined, artifactError);
                });
            }

            // A file or workspace-touched collaborative artifact wins over raw JSON payload state.
            const artifactInfo = SelectPrimaryArtifact([...fileArtifacts, ...touchedArtifacts], payloadArtifact);

            return {
                agentResult,
                conversationId,
                userMessageDetailId,
                agentResponseDetailId,
                artifactInfo,
                ...(artifactCreationError ? { artifactCreationError } : {})
            };

        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : 'Unknown error occurred';
            LogError(`RunAgentInConversation failed: ${errorMessage}`, undefined, error);
            // Stop any queued progress saves and drain an in-flight save before writing Error status.
            pendingProgressMessage = null;
            agentExecutionCompleted = true;
            await progressSaves;
            if (agentResponseDetail && agentResponseDetail.Status === 'In-Progress') {
                try {
                    await agentResponseDetail.EnsureSaveComplete();
                    agentResponseDetail.Status = 'Error';
                    agentResponseDetail.Message = errorMessage;
                    agentResponseDetail.Error = errorMessage;
                    if (!(await agentResponseDetail.Save())) {
                        LogError(`Failed to persist Error on conversation detail ${agentResponseDetail.ID}: ${AgentRunner.saveFailureReason(agentResponseDetail)}`);
                    }
                } catch (persistError) {
                    LogError(`Failed to persist Error on conversation detail after agent crash: ${persistError}`, undefined, persistError);
                }
            }
            throw error;
        } finally {
            // After the run's own writes, success or failure: the name call was already paid for.
            await saveGeneratedName?.();
        }
    }

    /**
     * Executes server-side handoff hops sequentially in the same turn while the active run's
     * result carries a resolved `handoff`.
     */
    public async FollowHandoffs<C = object>(input: FollowHandoffsInput<C>): Promise<HandoffHopOutcome[]> {
        const outcomes: HandoffHopOutcome[] = [];
        const onHopStart = input.hooks?.OnHopStart;
        const onHopEnd = input.hooks?.OnHopEnd;
        const baseHistory: ChatMessage[] = [...(input.params.conversationMessages ?? [])];

        let currentParams: ExecuteAgentParams<C> = input.params;
        let currentResult: ExecuteAgentResult = input.sourceResult;
        let currentRowId: string = input.sourceConversationDetailId;
        let hopIndex = 0;

        while (currentResult?.handoff) {
            const handoff = currentResult.handoff;
            const md = currentParams.provider ?? this._provider;
            const contextUser = currentParams.contextUser;
            const conversationWriter = input.ConversationWriter ?? contextUser;

            // Load the source ConversationDetail row so we can read its BranchID (and update it on refusal)
            let sourceRow: MJConversationDetailEntityExtended | undefined;
            let sourceRowLoaded = false;
            try {
                sourceRow = await md.GetEntityObject<MJConversationDetailEntityExtended>(
                    'MJ: Conversation Details',
                    conversationWriter
                );
                sourceRow?.MarkServerAuthoredReply?.();
                sourceRowLoaded = Boolean(sourceRow && await sourceRow.Load(currentRowId));
            } catch (err) {
                LogError(`FollowHandoffs: failed to load source conversation detail ${currentRowId}: ${err}`);
            }
            const sourceBranchId: string | null = sourceRowLoaded
                ? (sourceRow?.BranchID ?? currentParams.ConversationBranchID ?? null)
                : (currentParams.ConversationBranchID ?? null);

            // 1. Re-resolve target agent
            const trustedData = WithAgentRunDataTrustApplied(currentParams).Params.data;
            const resolution = await ResolveHandoffTarget({
                AgentName: handoff.targetAgentName,
                SourceAgentID: currentParams.agent.ID,
                HandoffChain: currentParams.handoffChain ?? [],
                HostAllowedIDs: HostAllowedAgentIDs(trustedData),
                ContextUser: contextUser,
                Agents: AIEngine.Instance.Agents,
            });

            if (resolution.Refusal) {
                const targetLabel = handoff.targetAgentName || handoff.targetAgentId;
                await this.recordRefusedHandoffOnSource(
                    currentResult,
                    sourceRowLoaded ? sourceRow : undefined,
                    targetLabel,
                    HandoffRefusalReasonText(resolution.Refusal.Reason, targetLabel)
                );
                break;
            }
            const resolvedTarget = resolution.Target;

            // 2. Resolve configuration preset for the target agent
            const presetResult = await ResolveConversationAgentPreset({
                ConversationID: input.conversationId,
                AgentID: resolvedTarget.ID,
                BranchID: sourceBranchId,
                ContextUser: contextUser,
                Provider: md,
            });

            // 3. Create target MJ: Conversation Details row via CreateAgentReplyDetail
            // so the instance carries MarkServerAuthoredReply() and the conversation writer user (A19).
            let targetRow: MJConversationDetailEntityExtended;
            try {
                targetRow = await this.CreateAgentReplyDetail({
                    conversationId: input.conversationId,
                    branchId: sourceBranchId,
                    agentId: resolvedTarget.ID,
                    contextUser: conversationWriter!,
                    parentId: currentRowId,
                    provider: md,
                });
            } catch (createErr) {
                const saveReason = createErr instanceof Error
                    ? createErr.message.replace(/^Failed to create agent response conversation detail:\s*/, '')
                    : String(createErr);
                LogError(`Failed to create handoff target conversation detail: ${saveReason}`);
                await this.recordRefusedHandoffOnSource(
                    currentResult,
                    sourceRowLoaded ? sourceRow : undefined,
                    resolvedTarget.Name || handoff.targetAgentName || handoff.targetAgentId,
                    saveReason
                );
                break;
            }

            // 4. Update source run's Handoff step OutputData with TargetConversationDetailID and preset details
            await this.updateSourceHandoffStepOutput(currentResult, targetRow.ID, presetResult);

            // 5. Notify OnHopStart hook
            const hopInfo: HandoffHopInfo = {
                hopIndex,
                sourceAgent: currentParams.agent,
                sourceConversationDetailId: currentRowId,
                targetAgent: resolvedTarget,
                targetConversationDetailId: targetRow.ID,
                preset: presetResult.Preset,
                presetSource: presetResult.Source,
                handoff,
            };
            const hopCallbacksResult = await onHopStart?.(hopInfo, {
                agentResult: currentResult,
                conversationDetailId: currentRowId,
            });
            const hopCallbacks: HandoffHopCallbacks | undefined = hopCallbacksResult || undefined;

            // 6. Build target ExecuteAgentParams (never copying payload, lastRunId, configurationId, override, or parentRun from source)
            const priorRunId = await this.lookupTargetPriorRunId(
                input.conversationId,
                resolvedTarget.ID,
                sourceBranchId,
                contextUser,
                md
            );

            const targetParams = this.buildHandoffTargetParams(
                currentParams,
                baseHistory,
                resolvedTarget,
                handoff,
                sourceBranchId,
                presetResult.Preset,
                priorRunId,
                hopCallbacks
            );

            // 7. Execute target agent in conversation
            let outcome: HandoffHopOutcome;
            let hopSucceeded = false;
            try {
                const hopRun = await this.RunAgentInConversation(targetParams, {
                    conversationId: input.conversationId,
                    agentResponseDetail: targetRow,
                    createArtifacts: input.createArtifacts,
                    ...(input.ConversationWriter ? { ConversationWriter: input.ConversationWriter } : {}),
                });

                outcome = {
                    hopIndex,
                    targetAgent: resolvedTarget,
                    targetConversationDetailId: targetRow.ID,
                    preset: presetResult.Preset,
                    presetSource: presetResult.Source,
                    agentResult: hopRun.agentResult,
                    artifactInfo: hopRun.artifactInfo,
                };
                hopSucceeded = true;
            } catch (error) {
                const errorMessage = error instanceof Error ? error.message : String(error);
                LogError(`FollowHandoffs hop ${hopIndex} failed: ${errorMessage}`, undefined, error);
                try {
                    targetRow.MarkServerAuthoredReply?.();
                    await targetRow.Load(targetRow.ID);
                    if (targetRow.Status === 'In-Progress') {
                        targetRow.Status = 'Error';
                        targetRow.Message = errorMessage;
                        targetRow.Error = errorMessage;
                        if (!(await targetRow.Save())) {
                            LogError(
                                `FollowHandoffs: failed to persist Error on target detail ${targetRow.ID}: ${AgentRunner.saveFailureReason(targetRow)}`
                            );
                        }
                    }
                } catch (persistError) {
                    LogError(`FollowHandoffs: failed to persist Error on target detail ${targetRow.ID}: ${persistError}`);
                }

                outcome = {
                    hopIndex,
                    targetAgent: resolvedTarget,
                    targetConversationDetailId: targetRow.ID,
                    preset: presetResult.Preset,
                    presetSource: presetResult.Source,
                    error: errorMessage,
                };
            }

            try {
                await onHopEnd?.(hopInfo, outcome);
            } catch (hookError) {
                LogError(`FollowHandoffs OnHopEnd hook failed on hop ${hopIndex}: ${hookError}`, undefined, hookError);
            }
            outcomes.push(outcome);

            if (!hopSucceeded || !outcome.agentResult?.handoff) {
                break;
            }

            currentParams = targetParams;
            currentResult = outcome.agentResult;
            currentRowId = targetRow.ID;
            hopIndex++;
        }

        return outcomes;
    }

    private findLatestHandoffStep(result: ExecuteAgentResult): MJAIAgentRunStepEntityExtended | undefined {
        const steps = result.agentRun?.Steps;
        const runStepId = result.handoff?.runStepId;
        if (!Array.isArray(steps) || !runStepId) {
            return undefined;
        }
        return steps.find(s => s?.ID && UUIDsEqual(s.ID, runStepId));
    }

    private async recordRefusedHandoffOnSource(
        sourceResult: ExecuteAgentResult,
        sourceRow: MJConversationDetailEntityExtended | undefined,
        targetLabel: string,
        refusalReason: string
    ): Promise<void> {
        let end = refusalReason.length;
        while (end > 0 && refusalReason.charCodeAt(end - 1) === 46) {
            end--;
        }
        const cleanReason = refusalReason.slice(0, end);
        const handoffStep = this.findLatestHandoffStep(sourceResult);
        if (handoffStep) {
            try {
                handoffStep.Status = 'Failed';
                handoffStep.ErrorMessage = refusalReason;
                handoffStep.CompletedAt = new Date();
                if (!(await handoffStep.Save())) {
                    LogError(
                        `FollowHandoffs: failed to save Failed status on Handoff step ${handoffStep.ID}: ${AgentRunner.saveFailureReason(handoffStep)}`
                    );
                }
            } catch (err) {
                LogError(`FollowHandoffs: failed to save Failed status on Handoff step: ${err}`);
            }
        }

        const notice = `I couldn't transfer you to ${targetLabel}: ${cleanReason}.`;
        if (sourceResult.agentRun) {
            const existingRunMessage = sourceResult.agentRun.Message ?? sourceRow?.Message;
            sourceResult.agentRun.Message = existingRunMessage
                ? `${existingRunMessage}\n\n${notice}`
                : notice;
        }

        if (sourceRow) {
            try {
                sourceRow.MarkServerAuthoredReply?.();
                sourceRow.Message = sourceRow.Message
                    ? `${sourceRow.Message}\n\n${notice}`
                    : notice;
                if (!(await sourceRow.Save())) {
                    LogError(
                        `FollowHandoffs: failed to append refusal notice to source detail ${sourceRow.ID}: ${AgentRunner.saveFailureReason(sourceRow)}`
                    );
                }
            } catch (err) {
                LogError(`FollowHandoffs: failed to append refusal notice to source detail ${sourceRow.ID}: ${err}`);
            }
        }
    }

    private async updateSourceHandoffStepOutput(
        sourceResult: ExecuteAgentResult,
        targetConversationDetailId: string,
        presetResult: { Preset: MJAIAgentConfigurationEntity | null; Source: AgentPresetSource }
    ): Promise<void> {
        const handoffStep = this.findLatestHandoffStep(sourceResult);
        if (!handoffStep) {
            return;
        }
        try {
            let parsedOutput: AgentRunnerJsonObject = {};
            if (handoffStep.OutputData) {
                try {
                    const parsed = JSON.parse(handoffStep.OutputData) as AgentRunnerJsonValue;
                    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                        parsedOutput = parsed as AgentRunnerJsonObject;
                    }
                } catch {
                    // keep empty object if prior OutputData was not valid JSON
                }
            }
            const presetName = presetResult.Preset
                ? presetResult.Preset.DisplayName || presetResult.Preset.Name
                : null;
            handoffStep.OutputData = JSON.stringify({
                ...parsedOutput,
                TargetConversationDetailID: targetConversationDetailId,
                PresetID: presetResult.Preset?.ID ?? null,
                PresetName: presetName,
                PresetSource: presetResult.Source,
            });
            if (!(await handoffStep.Save())) {
                LogError(
                    `FollowHandoffs: failed to update Handoff step OutputData on ${handoffStep.ID}: ${AgentRunner.saveFailureReason(handoffStep)}`
                );
            }
        } catch (err) {
            LogError(`FollowHandoffs: failed to update Handoff step OutputData: ${err}`);
        }
    }

    private async lookupTargetPriorRunId(
        conversationId: string,
        targetAgentId: string,
        branchId: string | null,
        contextUser: UserInfo | undefined,
        provider: IMetadataProvider
    ): Promise<string | undefined> {
        if (!contextUser) {
            return undefined;
        }
        try {
            const safeConvId = AgentRunner.filterId(conversationId, 'FollowHandoffs conversationId');
            const safeAgentId = AgentRunner.filterId(targetAgentId, 'FollowHandoffs targetAgentId');
            const safeBranchId = branchId ? AgentRunner.filterId(branchId, 'FollowHandoffs branchId') : null;
            const branches = safeBranchId
                ? await ConversationEngine.LoadBranchesFresh(safeConvId, contextUser, provider)
                : [];
            const settled = MJAIAgentRunEntityExtended.SettledStatuses.map(s => `'${s}'`).join(', ');
            const replyFilter = MJAIAgentRunEntityExtended.BuildReplyOnBranchPathFilter(
                safeConvId,
                safeBranchId,
                branches
            );
            const rv = RunView.FromMetadataProvider(provider);
            const result = await rv.RunView<{ ID: string }>(
                {
                    EntityName: 'MJ: AI Agent Runs',
                    ExtraFilter:
                        `ConversationID='${safeConvId}' AND Status IN (${settled}) ` +
                        `AND ParentRunID IS NULL AND AgentID='${safeAgentId}' AND ${replyFilter}`,
                    OrderBy: '__mj_CreatedAt DESC',
                    MaxRows: 1,
                    Fields: ['ID'],
                    ResultType: 'simple',
                },
                contextUser
            );
            if (result.Success && result.Results && result.Results.length > 0 && result.Results[0].ID) {
                return result.Results[0].ID;
            }
        } catch (err) {
            LogError(`FollowHandoffs: failed to look up prior run for agent ${targetAgentId}: ${err}`);
        }
        return undefined;
    }

    private buildHandoffTargetParams<C = object>(
        sourceParams: ExecuteAgentParams<C>,
        baseHistory: readonly ChatMessage[],
        targetAgent: MJAIAgentEntityExtended,
        handoff: AgentHandoffResult,
        branchId: string | null,
        preset: MJAIAgentConfigurationEntity | null,
        priorRunId: string | undefined,
        callbacks?: HandoffHopCallbacks
    ): ExecuteAgentParams<C> {
        const sourceName = sourceParams.agent.Name || 'Agent';
        const briefMsg = HandoffBriefMessage(sourceName, handoff.brief, handoff.reason);
        const effectiveBranchId = branchId ?? sourceParams.ConversationBranchID;

        const targetParams: ExecuteAgentParams<C> = {
            agent: targetAgent,
            conversationMessages: [
                { role: 'system', content: briefMsg },
                ...baseHistory,
            ],
            contextUser: sourceParams.contextUser,
            userId: sourceParams.userId,
            companyId: sourceParams.companyId,
            PrimaryScopeEntityName: sourceParams.PrimaryScopeEntityName,
            PrimaryScopeRecordID: sourceParams.PrimaryScopeRecordID,
            SecondaryScopes: sourceParams.SecondaryScopes,
            CredentialScope: sourceParams.CredentialScope,
            apiKeys: sourceParams.apiKeys,
            Audience: sourceParams.Audience,
            data: sourceParams.data,
            TrustReservedRunData: sourceParams.TrustReservedRunData,
            inputArtifacts: sourceParams.inputArtifacts,
            planMode: sourceParams.planMode,
            requestedSkillIDs: sourceParams.requestedSkillIDs,
            ConversationHistoryFrom: sourceParams.ConversationHistoryFrom,
            ...(effectiveBranchId !== undefined ? { ConversationBranchID: effectiveBranchId } : {}),
            sessionID: sourceParams.sessionID,
            cancellationToken: sourceParams.cancellationToken,
            provider: sourceParams.provider,
            context: sourceParams.context,
            handoffChain: [...(sourceParams.handoffChain ?? []), sourceParams.agent.ID],
            ...(sourceParams.UntrustedExternalSender === true ? { UntrustedExternalSender: true } : {}),
            ...(sourceParams.ParentRunTainted === true ? { ParentRunTainted: true } : {}),
            ...(sourceParams.SecurityEnvelope ? { SecurityEnvelope: sourceParams.SecurityEnvelope } : {}),
            ...(sourceParams.actionChanges?.length ? { actionChanges: [...sourceParams.actionChanges] } : {}),
            ...(sourceParams.subAgentChanges?.length ? { subAgentChanges: [...sourceParams.subAgentChanges] } : {}),
            ...(preset?.AIConfigurationID ? { configurationId: preset.AIConfigurationID } : {}),
            ...(priorRunId ? { lastRunId: priorRunId, autoPopulateLastRunPayload: true } : {}),
            ...(callbacks?.onProgress ? { onProgress: callbacks.onProgress } : {}),
            ...(callbacks?.onStreaming ? { onStreaming: callbacks.onStreaming } : {}),
        };

        return targetParams;
    }

    /**
     * Starts the "Name Conversation" prompt for a new conversation so it runs alongside the agent, and
     * returns the step that saves the generated name. That step runs after the run's own writes, which
     * share the request's connection. A failed generation or save keeps the initial name.
     */
    private startConversationNaming(
        conversation: MJConversationEntity,
        userMessage: string,
        contextUser: UserInfo,
        md: IMetadataProvider,
        credentials: Pick<ExecuteAgentParams, 'configurationId' | 'apiKeys' | 'CredentialScope'>
    ): () => Promise<void> {
        const initialName = conversation.Name;
        const naming = this.generateConversationName(userMessage, contextUser, md, credentials);
        return async () => {
            // Bounded: a run that failed or was cancelled early must not wait out the whole naming call.
            let timer: ReturnType<typeof setTimeout> | undefined;
            const gaveUp = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), AgentRunner.NAMING_WAIT_MS); });
            const nameResult = await Promise.race([naming, gaveUp]).finally(() => clearTimeout(timer));
            if (!nameResult?.name) {
                return;
            }
            // Re-read first: Save writes every column, so a stale instance would undo a rename or an
            // archive made during the run. A name someone already changed is kept. This runs in the run's
            // finally, so a reload that throws must not replace the run's result.
            if (!(await conversation.Load(conversation.ID).catch(() => false))) {
                LogError(`Failed to reload conversation ${conversation.ID} before saving its generated name`);
                return;
            }
            if (conversation.Name !== initialName) {
                return;
            }
            conversation.Name = nameResult.name;
            conversation.Description = nameResult.description || '';
            if (!(await conversation.Save())) {
                LogError(`Failed to save the generated name of conversation ${conversation.ID}: ${AgentRunner.saveFailureReason(conversation)}`);
            }
        };
    }

    /**
     * Gets the maximum version number for an artifact.
     * Used when creating new versions of explicitly specified artifacts.
     *
     * @param artifactId - The artifact ID to query
     * @param contextUser - The user context for the query
     * @returns The maximum version number, or 0 if no versions exist
     *
     * @example
     * ```typescript
     * const runner = new AgentRunner();
     * const maxVersion = await runner.GetMaxVersionForArtifact(artifactId, currentUser);
     * const newVersionNumber = maxVersion + 1;
     * ```
     */
    public async GetMaxVersionForArtifact(artifactId: string, contextUser: UserInfo, provider?: IMetadataProvider): Promise<number> {
        try {
            const rv = RunView.FromMetadataProvider(provider || this._provider);
            // conversation-scope: artifact-wide read; version numbers are unique per artifact across every path
            const result = await rv.RunView<MJArtifactVersionEntity>({
                EntityName: 'MJ: Artifact Versions',
                ExtraFilter: `ArtifactID='${AgentRunner.filterId(artifactId, 'GetMaxVersionForArtifact artifactId')}'`,
                OrderBy: 'VersionNumber DESC',
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'entity_object'
            }, contextUser);

            if (result.Success && result.Results && result.Results.length > 0) {
                return result.Results[0].VersionNumber || 0;
            }

            return 0;
        } catch (error) {
            LogError(`Error getting max version for artifact: ${(error as Error).message}`);
            return 0;
        }
    }

    /**
     * Checks whether the serialized content for a new artifact version is identical to the
     * latest existing version of the same artifact, using SHA-256 content hashing.
     *
     * When the content is unchanged, creating a new version adds noise without value.
     * This method computes the hash of the candidate content and compares it against
     * the `ContentHash` stored on the most recent version (populated by
     * `MJArtifactVersionEntityServer.Save()`).
     *
     * @param artifactId - The artifact whose latest version to compare against
     * @param candidateContent - The serialized (JSON-stringified) content that would become the new version
     * @param latestVersionNumber - The version number of the current latest version
     * @param contextUser - User context for the RunView query
     * @returns The existing version's ID if content is identical, or `null` if a new version should be created
     */
    protected async CheckForDuplicateVersion(
        artifactId: string,
        candidateContent: string,
        latestVersionNumber: number,
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<string | null> {
        const candidateHash = createHash('sha256').update(candidateContent, 'utf8').digest('hex');

        // `Number()` alone yields NaN for a non-numeric input, which would reach SQL Server as
        // `VersionNumber=NaN` and fail the query rather than match nothing. Every caller is
        // internal so this cannot fire today; the guard matches the care taken on the id path
        // above, and skipping the dedup check is the safe direction — it costs a duplicate
        // version at worst, where a thrown query costs the whole artifact.
        const latestVersion = Number(latestVersionNumber);
        if (!Number.isFinite(latestVersion)) {
            LogError(
                `CheckForDuplicateVersion: latestVersionNumber is not a finite number ` +
                `("${AgentRunner.describeUntrustedValue(latestVersionNumber)}") — skipping the duplicate check`
            );
            return null;
        }

        const rv = RunView.FromMetadataProvider(provider || this._provider);
        // conversation-scope: artifact-wide read; compares with the artifact's latest version number, which is global
        const result = await rv.RunView<{ ID: string; ContentHash: string; Content?: string | null }>({
            EntityName: 'MJ: Artifact Versions',
            ExtraFilter: `ArtifactID='${AgentRunner.filterId(artifactId, 'CheckForDuplicateVersion artifactId')}' AND VersionNumber=${latestVersion}`,
            Fields: ['ID', 'ContentHash', 'Content'],
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'simple'
        }, contextUser);

        if (result.Success && result.Results.length > 0) {
            const existing = result.Results[0];
            if (existing.ContentHash === candidateHash) {
                return existing.ID;
            }
            // Fallback for pre-existing versions stored with unsorted JSON key order: compare canonical JSON
            if (typeof existing.Content === 'string' && existing.Content.trim().length > 0) {
                try {
                    const parsedExisting = JSON.parse(existing.Content) as unknown;
                    if (SerializeCanonicalJson(parsedExisting) === candidateContent) {
                        return existing.ID;
                    }
                } catch {
                    // Non-JSON stored content — rely solely on ContentHash above
                }
            }
        }

        return null;
    }

    /**
     * Creates a `ConversationDetailArtifact` junction record linking an artifact version
     * to a conversation detail, then returns the standard artifact result tuple.
     *
     * Extracted as a helper so both the normal version-creation path and the
     * duplicate-skip path can share the same linking and return logic.
     *
     * @param versionId - The artifact version ID to link
     * @param conversationDetailId - The conversation detail to link to
     * @param artifactId - The parent artifact ID (passed through to the return value)
     * @param versionNumber - The version number (passed through to the return value)
     * @param contextUser - User context for the save operation
     * @param provider - Metadata provider for entity creation
     * @returns The standard artifact result tuple
     */
    protected async LinkArtifactToConversationDetail(
        versionId: string,
        conversationDetailId: string,
        artifactId: string,
        versionNumber: number,
        contextUser: UserInfo,
        provider: IMetadataProvider
    ): Promise<{ artifactId: string; versionId: string; versionNumber: number }> {
        const junction = await provider.GetEntityObject<MJConversationDetailArtifactEntity>(
            'MJ: Conversation Detail Artifacts',
            contextUser
        );
        junction.ConversationDetailID = conversationDetailId;
        junction.ArtifactVersionID = versionId;
        junction.Direction = 'Output';

        await SaveEntityWithTransientRetry(junction, 'Failed to create artifact-message association', {
            OperationLabel: `link artifact ${artifactId} version ${versionId} to conversation detail ${conversationDetailId}`,
        });

        LogStatus(`Linked artifact to conversation detail ${conversationDetailId}`);

        return { artifactId, versionId, versionNumber };
    }

    /**
     * Handles an unchanged payload whose content matches an existing artifact version.
     * Skips creating a duplicate `ConversationDetailArtifact` row when that version is already
     * linked as `Output` on this conversation/branch path; only links when absent from the path
     * (e.g., an unlinked version or a forked branch regenerating a sibling branch's version).
     */
    private async reuseVersionForReply(
        versionId: string,
        conversationDetailId: string,
        artifactId: string,
        versionNumber: number,
        contextUser: UserInfo,
        provider: IMetadataProvider
    ): Promise<{ artifactId: string; versionId: string; versionNumber: number } | undefined> {
        const linkState = await CheckExistingOutputLinksOnConversationPath(
            conversationDetailId,
            versionId,
            contextUser,
            provider
        );
        if (linkState === 'error') {
            return undefined;
        }
        if (linkState === 'already_on_path') {
            LogStatus(
                `Skipping duplicate artifact link for version ${versionNumber} of artifact ${artifactId} — ` +
                `already linked on this conversation path`
            );
            return undefined;
        }

        LogStatus(`Reusing version ${versionNumber} of artifact ${artifactId} for this reply (identical content)`);
        return this.LinkArtifactToConversationDetail(
            versionId, conversationDetailId, artifactId, versionNumber, contextUser, provider
        );
    }

    /**
     * Finds the most recent artifact for a conversation detail to determine versioning.
     * Queries the junction table to locate artifacts linked to a specific conversation message.
     *
     * @param conversationDetailId - The conversation detail ID to query
     * @param contextUser - The user context for the query
     * @returns Artifact info if exists, null if this is the first artifact for this message
     *
     * @example
     * ```typescript
     * const runner = new AgentRunner();
     * const previousArtifact = await runner.FindPreviousArtifactForMessage(detailId, currentUser);
     * if (previousArtifact) {
     *     console.log(`Found artifact ${previousArtifact.artifactId} at version ${previousArtifact.versionNumber}`);
     * }
     * ```
     */
    public async FindPreviousArtifactForMessage(
        conversationDetailId: string,
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<{ artifactId: string; versionNumber: number } | null> {
        try {
            const rv = RunView.FromMetadataProvider(provider || this._provider);
            const result = await rv.RunView<MJConversationDetailArtifactEntity>({
                EntityName: 'MJ: Conversation Detail Artifacts',
                ExtraFilter: `ConversationDetailID='${AgentRunner.filterId(conversationDetailId, 'FindPreviousArtifactForMessage conversationDetailId')}' AND Direction='Output'`,
                OrderBy: '__mj_CreatedAt DESC',
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'entity_object'
            }, contextUser);

            if (!result.Success || !result.Results || result.Results.length === 0) {
                return null;
            }

            const junction = result.Results[0];
            const md = provider || this._provider;
            const version = await md.GetEntityObject<MJArtifactVersionEntity>(
                'MJ: Artifact Versions',
                contextUser
            );

            let loaded = false;
            try {
                loaded = await version.Load(junction.ArtifactVersionID);
            } catch (loadError) {
                LogStatus(
                    `Previous artifact version ${junction.ArtifactVersionID} is not accessible to user ${contextUser.ID} (${(loadError as Error)?.message ?? 'access denied'}) — falling back to create-new`
                );
                return null;
            }

            if (!loaded) {
                LogStatus(
                    `Previous artifact version ${junction.ArtifactVersionID} could not be loaded for user ${contextUser.ID} — falling back to create-new`
                );
                return null;
            }

            return {
                artifactId: version.ArtifactID,
                versionNumber: version.VersionNumber
            };
        } catch (error) {
            LogError(`Error finding previous artifact: ${(error as Error).message}`);
            return null;
        }
    }

    /**
     * Processes agent completion to create artifacts from the agent's payload.
     * Handles artifact creation, versioning, and linking to conversation details.
     *
     * This method implements intelligent artifact versioning:
     * 0. If the agent supplied an artifactDirective, it decides: 'suppress' → nothing;
     *    'create-new' → new artifact (sourceArtifactId ignored); 'version-source' → version
     *    targetArtifactId, else sourceArtifactId. A directive-named target is model output and is
     *    vetted first (UUID shape, existence, and the caller's right to write to it — see
     *    {@link VetArtifactVersionTarget}); anything failing falls back down the ladder to the
     *    caller's sourceArtifactId and then to the historical chain, so a directive can never widen
     *    what the caller was already allowed to do.
     * 1. Otherwise, if sourceArtifactId is provided (explicit continuity), creates new version of that artifact
     * 2. Otherwise, checks for previous artifacts on this conversation detail
     * 3. If previous artifact exists, creates new version of it
     * 4. If no previous artifact, creates entirely new artifact
     *
     * When the payload equals the version a new one would follow, no version is created. Inside a
     * conversation that existing version is linked to the reply (an `Output` link, unless one
     * exists) and returned; if the link-exists read fails, nothing is written and the method returns
     * `undefined`. Outside a conversation the method returns `undefined`.
     *
     * Respects the agent's ArtifactCreationMode configuration:
     * - "Never": Skips artifact creation entirely
     * - "System Only": Creates artifact with Visibility='System Only'
     * - Other modes: Creates artifact with Visibility='Always'
     *
     * @param agentResult - The result from agent execution containing the payload
     * @param conversationDetailId - The conversation detail to link the artifact to. May be
     *   `undefined` for runs executed OUTSIDE a conversation context (e.g. realtime voice
     *   delegations): the artifact + version are still created, but the previous-artifact lookup
     *   and the `ConversationDetailArtifact` junction link are skipped.
     * @param sourceArtifactId - Optional explicit artifact to version from (agent continuity)
     * @param contextUser - The user context for the operation
     * @returns Artifact metadata if created, undefined if skipped or failed
     *
     * @example
     * ```typescript
     * const runner = new AgentRunner();
     * const artifactInfo = await runner.ProcessAgentArtifacts(
     *     agentResult,
     *     conversationDetailId,
     *     sourceArtifactId, // Optional
     *     currentUser
     * );
     * if (artifactInfo) {
     *     console.log(`Created artifact ${artifactInfo.artifactId} version ${artifactInfo.versionNumber}`);
     * }
     * ```
     */
    /**
     * Resolves the effective agent and ArtifactCreationMode for payload artifact persistence,
     * applying the specialist sub-agent delegation promotion rule shared with `ProcessAgentArtifacts`.
     */
    private async resolveEffectiveArtifactCreationConfig(
        fallbackAgent: MJAIAgentEntityExtended | undefined,
        agentRun: MJAIAgentRunEntityExtended | undefined,
        contextUser: UserInfo
    ): Promise<{ agent: MJAIAgentEntityExtended | undefined; creationMode: MJAIAgentEntityExtended['ArtifactCreationMode'] | undefined }> {
        await AIEngine.Instance.Config(false, contextUser);
        const agentsById = IndexByUUID(AIEngine.Instance.Agents);
        let agent = (agentRun?.AgentID ? agentsById.Get(agentRun.AgentID) : undefined) ?? fallbackAgent;
        const initEff = agent ? SafeResolveEffectiveAgentProperties(agent) : undefined;
        let creationMode = initEff?.ArtifactCreationMode ?? agent?.ArtifactCreationMode;
        if ((creationMode === 'Never' || creationMode === 'System Only' || !(initEff?.DefaultArtifactTypeID ?? agent?.DefaultArtifactTypeID)) && agentRun?.Steps?.length) {
            for (let i = agentRun.Steps.length - 1; i >= 0; i--) {
                const step = agentRun.Steps[i];
                if (step.StepType === 'Sub-Agent' && step.Success && !AgentRunner.isRelatedSubAgentStep(step)) {
                    const subAgentId = step.TargetID || step.SubAgentRun?.AgentID;
                    const delegatedAgent = subAgentId ? agentsById.Get(subAgentId) : undefined;
                    const delEff = delegatedAgent ? SafeResolveEffectiveAgentProperties(delegatedAgent) : undefined;
                    const delMode = delEff?.ArtifactCreationMode ?? delegatedAgent?.ArtifactCreationMode;
                    const delTypeId = delEff?.DefaultArtifactTypeID ?? delegatedAgent?.DefaultArtifactTypeID;
                    if (delegatedAgent && delMode !== 'Never' && (delTypeId != null || delMode === 'Always')) {
                        agent = delegatedAgent;
                        creationMode = delMode;
                        break;
                    }
                }
            }
        }

        return { agent, creationMode };
    }

    /**
     * Returns true when `RunAgentInConversation` can safely defer internal `'System Only'` payload
     * artifact persistence off the reply critical path: the run carries no explicit `artifactDirective`
     * and the effective artifact creation mode (after sub-agent delegation resolution) is `'System Only'`.
     */
    private async shouldDeferSystemOnlyPayloadArtifact<R>(
        agent: MJAIAgentEntityExtended,
        agentResult: ExecuteAgentResult<R>,
        contextUser: UserInfo
    ): Promise<boolean> {
        if (!agentResult.success || !agentResult.payload || agentResult.artifactDirective != null) {
            return false;
        }
        const { creationMode } = await this.resolveEffectiveArtifactCreationConfig(agent, agentResult.agentRun, contextUser);
        return creationMode === 'System Only';
    }

    public async ProcessAgentArtifacts<R = AgentRunnerJsonObject>(
        agentResult: ExecuteAgentResult<R>,
        conversationDetailId: string | undefined,
        sourceArtifactId: string | undefined,
        contextUser: UserInfo,
        provider?: IMetadataProvider,
        onArtifactError?: (errorMessage: string) => void
    ): Promise<{ artifactId: string; versionId: string; versionNumber: number } | undefined> {
        const payload = agentResult.payload;
        const agentRun = agentResult.agentRun;

        if (!payload || Object.keys(payload).length === 0) {
            LogStatus('No payload to create artifact from');
            return undefined;
        }

        // Check agent's ArtifactCreationMode (including delegated specialist promotion)
        const { agent, creationMode } = await this.resolveEffectiveArtifactCreationConfig(undefined, agentRun, contextUser);

        if (creationMode === 'Never') {
            LogStatus(`Skipping artifact creation - agent "${agent?.Name}" has ArtifactCreationMode='Never'`);
            return undefined;
        }

        try {
            const md = provider || this._provider;

            // Target selection: the agent's directive first (it knows what the payload IS —
            // a deliverable, a draft, a plan), then the legacy chain
            // (sourceArtifactId → previous artifact on this message → new artifact).
            // An unrecognized behavior drops the WHOLE directive, not just its targeting. Every
            // field of it is model output, and a `behavior` this consumer cannot parse means the
            // producer and this consumer disagree about the wire format — which is no basis for
            // trusting the object's other fields. Keeping the raw directive here would let one the
            // log says is being ignored still name the artifact through `createArtifactHeader` AND
            // suppress the extracted-name fallback below, so "ignored" would silently mean two
            // behavior changes.
            const rawDirective = agentResult.artifactDirective;
            const behaviorRecognized = !rawDirective || IsKnownArtifactBehavior(rawDirective.behavior);
            const directive = behaviorRecognized ? rawDirective : undefined;
            if (!behaviorRecognized) {
                LogError(
                    `Ignoring artifact directive from agent "${agent?.Name}": unrecognized behavior ` +
                    `("${AgentRunner.describeUntrustedValue(rawDirective!.behavior)}") — using the historical chain instead`
                );
            }
            // planArtifactTarget discards a non-string targetArtifactId silently (it is pure and
            // cannot log). Before this check lived in the pure function, VetArtifactVersionTarget
            // logged such a value as "not a valid artifact ID"; keep that visibility here so a
            // producer sending the wrong JSON type shows up in the run log rather than only as an
            // artifact that versioned the run's source.
            if (directive?.behavior === 'version-source') {
                const rawTarget: AgentRunnerJsonValue = directive.targetArtifactId;
                if (rawTarget !== undefined && rawTarget !== null && typeof rawTarget !== 'string') {
                    LogError(
                        `Ignoring targetArtifactId from agent "${agent?.Name}": ` +
                        `"${AgentRunner.describeUntrustedValue(rawTarget)}" is not a string — ` +
                        `versioning the run's sourceArtifactId instead`
                    );
                }
            }
            let plan = PlanArtifactTarget(directive, sourceArtifactId);
            if (plan.kind === 'suppress') {
                LogStatus(`Skipping artifact creation - agent "${agent?.Name}" suppressed artifacts for this step`);
                return undefined;
            }

            // Governed collaborative artifacts created/mutated mid-run via ArtifactToolManager or
            // GovernedArtifactService already persisted their authoritative MJ: Artifact Versions row.
            // Never overwrite those artifacts with JSON.stringify(agentResult.payload), and do not emit
            // a legacy payload artifact when the run's deliverable was produced via artifact tools without
            // an explicit create-new directive.
            const touchedArtifactIds = new Set<string>(
                (agentResult.touchedArtifacts ?? [])
                    .map((item) => (item.ArtifactID ?? '').trim().toLowerCase())
                    .filter(Boolean)
            );
            if (plan.kind === 'legacy' && touchedArtifactIds.size > 0) {
                LogStatus(
                    `Skipping legacy payload artifact creation for agent "${agent?.Name}" - ` +
                    `${touchedArtifactIds.size} governed artifact(s) already persisted via artifact tools`
                );
                return undefined;
            }

            // Vet whatever artifact we are about to version, then walk DOWN the fallback ladder on
            // failure: a directive-named target degrades to the caller's sourceArtifactId, and a bad
            // sourceArtifactId degrades to the historical chain. Each rung is re-vetted, so a value
            // rejected on one rung can never re-enter on the next (an agent echoing the run's own
            // source id back as its target used to do exactly that: rejected as model output, then
            // versioned anyway as a caller id, logged as both "not readable" and "creating version N").
            const rejectedIds = new Set<string>();
            const rejectedCandidateIds: string[] = [];
            while (plan.kind === 'version') {
                const candidateId = typeof plan.artifactId === 'string' && IsValidUUID(plan.artifactId)
                    ? plan.artifactId.trim()
                    : undefined;
                if (candidateId && touchedArtifactIds.has(candidateId.toLowerCase())) {
                    LogStatus(
                        `Skipping payload artifact version for ${candidateId} - ` +
                        `artifact was already persisted via governed artifact tools in this run`
                    );
                    return undefined;
                }
                const vetted = await this.VetArtifactVersionTarget(plan, contextUser, md, agent?.Name, rejectedIds);
                if (vetted) {
                    plan = vetted;
                    break;
                }
                if (candidateId) {
                    rejectedCandidateIds.push(candidateId);
                }
                plan = plan.source === 'directive'
                    ? PlanArtifactTarget(undefined, sourceArtifactId) // drop the directive, keep the caller's id
                    : { kind: 'legacy' };                             // the caller's own id failed; nothing left to try
            }

            if (plan.kind === 'legacy' && touchedArtifactIds.size > 0) {
                LogStatus(
                    `Skipping legacy payload artifact creation for agent "${agent?.Name}" - ` +
                    `${touchedArtifactIds.size} governed artifact(s) already persisted via artifact tools`
                );
                return undefined;
            }

            let artifactId: string;
            let newVersionNumber: number;
            let isNewArtifact = false;
            let forkedSourceArtifactId: string | undefined;
            let forkCommentNote: string | undefined;
            // Known for a new header; looked up for an existing artifact when the version is built.
            let artifactTypeId: string | null = null;

            if (plan.kind === 'version') {
                const maxVersion = await this.GetMaxVersionForArtifact(plan.artifactId, contextUser, provider);
                artifactId = plan.artifactId;
                newVersionNumber = maxVersion + 1;
                LogStatus(`Creating version ${newVersionNumber} of artifact ${artifactId} (${plan.source === 'directive' ? 'agent directive' : 'sourceArtifactId'})`);
            } else {
                // Legacy: look behind this message (only inside a conversation). 'create-new' skips the lookup.
                let previousArtifact = (plan.kind === 'legacy' && conversationDetailId)
                    ? await this.FindPreviousArtifactForMessage(conversationDetailId, contextUser, md)
                    : null;

                if (previousArtifact) {
                    const prevCandidateId = IsValidUUID(previousArtifact.artifactId)
                        ? previousArtifact.artifactId.trim()
                        : undefined;
                    const vettedPrevious = await this.VetArtifactVersionTarget(
                        { kind: 'version', artifactId: previousArtifact.artifactId, source: 'caller' },
                        contextUser,
                        md,
                        agent?.Name,
                        rejectedIds,
                        'legacy previousArtifact'
                    );
                    if (!vettedPrevious) {
                        if (prevCandidateId) {
                            rejectedCandidateIds.push(prevCandidateId);
                        }
                        LogStatus(
                            `Previous artifact ${previousArtifact.artifactId} is not editable by user ${contextUser.ID} — falling back to create-new`
                        );
                        previousArtifact = null;
                    } else {
                        previousArtifact = {
                            artifactId: vettedPrevious.artifactId,
                            versionNumber: previousArtifact.versionNumber
                        };
                    }
                }

                if (previousArtifact) {
                    if (touchedArtifactIds.has(previousArtifact.artifactId.trim().toLowerCase())) {
                        LogStatus(
                            `Skipping payload artifact version for ${previousArtifact.artifactId} - ` +
                            `artifact was already persisted via governed artifact tools in this run`
                        );
                        return undefined;
                    }
                    const maxVersion = await this.GetMaxVersionForArtifact(previousArtifact.artifactId, contextUser, provider);
                    artifactId = previousArtifact.artifactId;
                    newVersionNumber = Math.max(previousArtifact.versionNumber, maxVersion) + 1;
                    LogStatus(`Creating version ${newVersionNumber} of existing artifact ${artifactId}`);
                } else {
                    if (plan.kind !== 'create-new') {
                        const normalizedCallerSource =
                            typeof sourceArtifactId === 'string' && IsValidUUID(sourceArtifactId)
                                ? sourceArtifactId.trim()
                                : undefined;
                        forkedSourceArtifactId =
                            normalizedCallerSource && rejectedIds.has(normalizedCallerSource.toLowerCase())
                                ? normalizedCallerSource
                                : rejectedCandidateIds[0];
                        if (forkedSourceArtifactId) {
                            const callerDisplayName =
                                contextUser.Name?.trim() || contextUser.Email?.trim() || 'current user';
                            forkCommentNote =
                                `Forked new artifact from ${forkedSourceArtifactId} because edit access was not granted on the source artifact for user ${callerDisplayName}.`;
                        }
                    }
                    const artifact = await this.createArtifactHeader(
                        md,
                        contextUser,
                        agent,
                        creationMode,
                        directive,
                        payload as AgentRunnerJsonValue | object,
                        forkCommentNote,
                        agentResult.payloadArtifactTypeID
                    );
                    artifactId = artifact.ID;
                    artifactTypeId = artifact.TypeID;
                    newVersionNumber = 1;
                    isNewArtifact = true;
                    LogStatus(`Created new artifact: ${artifact.Name} (${artifactId})${plan.kind === 'create-new' ? ' per agent directive' : ''}`);
                    if (forkedSourceArtifactId) {
                        const failedGrantRecipients = await this.grantForkedArtifactReadPermissions(
                            md,
                            artifactId,
                            forkedSourceArtifactId,
                            conversationDetailId,
                            contextUser
                        );
                        if (failedGrantRecipients.length > 0) {
                            const warningNote =
                                `Warning: read access could not be automatically granted to conversation participant(s): ${failedGrantRecipients.join(', ')}.`;
                            forkCommentNote = forkCommentNote
                                ? `${forkCommentNote} ${warningNote}`
                                : warningNote;
                            artifact.Comments = forkCommentNote;
                            const savedWarning = await artifact.Save();
                            if (!savedWarning) {
                                LogError(
                                    `Failed to save fork permission warning comment on artifact ${artifact.ID}: ${
                                        artifact.LatestResult?.CompleteMessage ||
                                        artifact.LatestResult?.Message ||
                                        'Save() returned false'
                                    }`
                                );
                            }
                        }
                    }
                }
            }

            // Serialize the payload canonically once — used for both dedup check and version creation
            const serializedContent = SerializeCanonicalJson(payload);

            // Identical content creates no new version. Inside a conversation the existing version
            // is linked to this reply instead; outside one there is nothing to link.
            if (!isNewArtifact && newVersionNumber > 1) {
                const latestVersionNumber = newVersionNumber - 1;
                const existingVersionId = await this.CheckForDuplicateVersion(
                    artifactId, serializedContent, latestVersionNumber, contextUser, provider
                );
                if (existingVersionId) {
                    if (!conversationDetailId) {
                        console.debug(`Skipping duplicate artifact version — content identical to version ${latestVersionNumber}`);
                        return undefined;
                    }
                    return await this.reuseVersionForReply(
                        existingVersionId, conversationDetailId, artifactId, latestVersionNumber, contextUser, md
                    );
                }
            }

            // Create artifact version with content
            const version = await md.GetEntityObject<MJArtifactVersionEntity>(
                'MJ: Artifact Versions',
                contextUser
            );
            version.ArtifactID = artifactId;
            version.VersionNumber = newVersionNumber;
            version.Content = serializedContent;
            version.UserID = contextUser.ID;
            // Preview plugins match on the version's MIME type; without it their contentType arm never
            // fires for payload artifacts (#4597).
            version.MimeType = await this.ResolvePayloadVersionMimeType(
                artifactTypeId ?? await this.GetArtifactTypeIDForArtifact(artifactId, contextUser, provider),
                contextUser
            );

            const directiveName = AgentRunner.safeDirectiveText(directive?.name, AgentRunner.ARTIFACT_NAME_MAX_LENGTH);
            const directiveDescription = AgentRunner.safeDirectiveText(directive?.description);
            const payloadRecord = (typeof payload === 'object' && payload !== null && !Array.isArray(payload))
                ? (payload as AgentRunnerJsonObject)
                : undefined;
            const reportRecord = (typeof payloadRecord?.report === 'object' && payloadRecord.report !== null && !Array.isArray(payloadRecord.report))
                ? (payloadRecord.report as AgentRunnerJsonObject)
                : undefined;
            const synthesisRecord = (typeof payloadRecord?.synthesis === 'object' && payloadRecord.synthesis !== null && !Array.isArray(payloadRecord.synthesis))
                ? (payloadRecord.synthesis as AgentRunnerJsonObject)
                : undefined;
            const payloadName = AgentRunner.safeDirectiveText(
                payloadRecord?.title ?? payloadRecord?.name ?? payloadRecord?.savedQueryName ?? reportRecord?.name,
                AgentRunner.ARTIFACT_NAME_MAX_LENGTH
            );
            const payloadDescription = AgentRunner.safeDirectiveText(
                payloadRecord?.description ?? payloadRecord?.interpretation ?? reportRecord?.description ?? synthesisRecord?.executiveSummary
            );

            if (directiveName || payloadName) {
                version.Name = directiveName || payloadName || null;
            }
            if (directiveDescription || payloadDescription) {
                version.Description = directiveDescription || payloadDescription || null;
            }
            if (forkCommentNote) {
                version.Comments = forkCommentNote;
            }

            await SaveEntityWithTransientRetry(version, 'Failed to save artifact version', {
                OperationLabel: `save artifact version ${newVersionNumber} for artifact ${artifactId}`,
            });

            LogStatus(`Created artifact version ${newVersionNumber} (${version.ID})`);

            // First version of a new artifact: adopt the extracted Name/Description attribute (or payload title/description)
            // unless the agent explicitly named/described it via artifactDirective.
            if (isNewArtifact && newVersionNumber === 1 && (!directiveName || !directiveDescription)) {
                const attrs = (version as ArtifactVersionWithAttributes).Attributes;
                const nameAttr = attrs?.find((attr) =>
                    attr.StandardProperty === 'name' || attr.Name?.toLowerCase() === 'name'
                );
                const descAttr = attrs?.find((attr) =>
                    attr.StandardProperty === 'description' || attr.Name?.toLowerCase() === 'description'
                );

                const cleanAttr = (val: string | undefined, maxLen?: number): string | undefined => {
                    const trimmed = val?.trim();
                    if (!trimmed || trimmed.toLowerCase() === 'null') {
                        return undefined;
                    }
                    const unquoted = trimmed.replace(/^["']|["']$/g, '').trim();
                    return AgentRunner.safeDirectiveText(unquoted, maxLen);
                };

                const resolvedName = !directiveName ? (cleanAttr(nameAttr?.Value, AgentRunner.ARTIFACT_NAME_MAX_LENGTH) || payloadName) : undefined;
                const resolvedDescription = !directiveDescription ? (cleanAttr(descAttr?.Value) || payloadDescription) : undefined;

                if (resolvedName || resolvedDescription) {
                    const artifact = await md.GetEntityObject<MJArtifactEntity>(
                        'MJ: Artifacts',
                        contextUser
                    );

                    if (await artifact.Load(artifactId)) {
                        if (resolvedName) {
                            artifact.Name = resolvedName;
                        }
                        if (resolvedDescription) {
                            artifact.Description = resolvedDescription;
                        }
                        if (await artifact.Save()) {
                            LogStatus(`Updated artifact name to: ${artifact.Name}`);
                        }
                    }
                }
            }

            // Link the new version to this conversation detail and return. Outside a
            // conversation context (no detail id) there is nothing to link — return directly.
            if (!conversationDetailId) {
                return { artifactId, versionId: version.ID, versionNumber: newVersionNumber };
            }
            return await this.LinkArtifactToConversationDetail(
                version.ID, conversationDetailId, artifactId, newVersionNumber, contextUser, md
            );
        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            const conversationId = agentRun?.ConversationID ?? undefined;
            const agentRunId = agentRun?.ID ?? undefined;
            LogError(
                `Failed to process agent artifacts (conversationId=${conversationId ?? 'none'}, ` +
                `conversationDetailId=${conversationDetailId ?? 'none'}, ` +
                `agentRunId=${agentRunId ?? 'none'}, ` +
                `agent=${agent?.Name ?? 'unknown'}): ${errorMessage}`,
                undefined,
                error
            );
            onArtifactError?.(errorMessage);
            return undefined;
        }
    }

    /**
     * Renders an untrusted value for a log line without trusting it to render itself.
     *
     * Directives arrive as parsed JSON, so a field declared `string` can hold any JSON value.
     * `String(value)` is not safe on such a value — `{ toString: 'x' }` shadows `toString` with a
     * non-callable, and `String()` throws — and a value that throws while being logged aborts the
     * whole artifact write, which is the failure this helper exists to prevent.
     *
     * @param value - Any value, however malformed.
     * @returns A short single-line description, never throwing.
     */
    private static describeUntrustedValue(value: AgentRunnerJsonValue | object | symbol | bigint): string {
        let text: string;
        try {
            text = typeof value === 'string' ? value : (JSON.stringify(value) ?? Object.prototype.toString.call(value));
        } catch {
            // Circular structure, a throwing getter, or a BigInt.
            text = Object.prototype.toString.call(value);
        }
        return text.replace(/\s+/g, ' ').slice(0, 64);
    }

    /**
     * Escapes an id for interpolation into a `RunView.ExtraFilter`, warning when the value cannot
     * be an id at all.
     *
     * `RunViewParams.ExtraFilter` is a raw SQL fragment with no parameterized form, so every id
     * this class puts into one is escaped HERE — at the query builder — rather than at whichever
     * call site happened to be audited. `ValidateUserProvidedSQLClause` upstream blacklists
     * statement keywords but permits `OR`, so an unescaped id remains a real predicate-injection
     * surface; escaping at the builder covers every caller, present and future, including the
     * caller-supplied `sourceArtifactId` that arrives straight from the GraphQL boundary.
     *
     * @param id - The id to interpolate.
     * @param label - What the id is, for the warning.
     * @returns The escaped id, ready to sit inside single quotes.
     */
    private static filterId(id: string, label: string): string {
        if (!IsValidUUID(id)) {
            LogError(`${label} is not a UUID-shaped id ("${AgentRunner.describeUntrustedValue(id)}") — this query cannot match a row`);
        }
        return EscapeSQLString(id);
    }

    /**
     * Coerces one of a directive's free-text fields into something safe to persist.
     *
     * The field is model output: it may be absent, may not be a string at all, may be whitespace,
     * and may be far longer than its column. Anything unusable becomes `undefined` so the caller
     * falls back to its own default, and anything over-long is clamped rather than allowed to fail
     * `BaseEntity.Validate` — a rejected `Save()` would discard the entire artifact, so a truncated
     * title is strictly better than no artifact.
     *
     * @param value - The directive field (`name` or `description`).
     * @param maxLength - Column limit to clamp to; omit for `nvarchar(MAX)` columns.
     * @returns The trimmed (and clamped) text, or `undefined` when there is nothing usable.
     */
    private static safeDirectiveText(value: AgentRunnerJsonValue, maxLength?: number): string | undefined {
        if (typeof value !== 'string') {
            return undefined;
        }
        const trimmed = value.trim();
        if (trimmed.length === 0) {
            return undefined;
        }
        return maxLength != null && trimmed.length > maxLength ? trimmed.slice(0, maxLength) : trimmed;
    }

    /**
     * Vets one rung of the version-target ladder, returning the plan with a normalized id when the
     * target is usable and `null` when the caller should fall back.
     *
     * Three things are checked, in cost order:
     *
     * 1. **Shape.** The id must be a UUID-shaped string. This matters because it is interpolated
     *    into the `ExtraFilter` fragments built by {@link GetMaxVersionForArtifact} and
     *    {@link CheckForDuplicateVersion}; those escape what they are handed, but an id that is not
     *    a UUID cannot name an artifact, so rejecting it here turns a doomed query into a clean
     *    fallback. The id is then TRIMMED for downstream use — `IsValidUUID` tolerates surrounding
     *    whitespace, so a value with a trailing newline passes validation and would otherwise reach
     *    `ArtifactID='<uuid>\n'` and fail as a SQL conversion error.
     * 2. **Existence** — directive-named targets only.
     * 3. **Authorization** — directive-named targets only. `vwArtifacts` carries no per-user
     *    predicate and no row-level-security filter, so a row loading successfully proves only that
     *    it EXISTS. Without this check an agent could name any artifact id in the instance and have
     *    the run's payload appended to it as a new version. The caller must own the artifact or hold
     *    an explicit `CanEdit` grant on it.
     *
     * Existence and authorization resolve in ONE `RunViews` round trip, and via `RunView` rather
     * than `BaseEntity.Load` deliberately: `Load` THROWS on a permission denial, a SQL conversion
     * error or any transient DB fault, and a throw here would propagate to the method-wide catch and
     * lose the whole artifact — the opposite of the graceful fallback this is meant to provide.
     *
     * A caller-supplied `sourceArtifactId` is shape-checked but NOT loaded or authorized: it is a
     * server-side argument rather than model output, and adding a round trip plus a new denial mode
     * to that path would change behavior for every existing agent. (The pre-existing exposure on
     * that path — any authenticated caller may name any artifact id — is unchanged by this PR and
     * wants its own fix.) One exception, and it is deliberate rather than incidental: if the agent
     * named the SAME id first and it failed authorization, `rejectedIds` refuses it on the caller
     * rung too. The caller path still performs no authorization of its own; it just cannot be used
     * to launder an id this run has already refused.
     *
     * **Why this does not call `PermissionEngine` / `ArtifactPermissionProvider`.** That provider
     * (`MJCoreEntities/src/custom/PermissionProviders/ArtifactPermissionProvider.ts`) answers
     * "may this user Update this artifact" from the permission ROWS, and is the right home for that
     * question in general — see `guides/UNIFIED_PERMISSIONS_GUIDE.md` §1. It is not used here for
     * two reasons specific to this path. First, it answers only half the question: it reads grant
     * rows and does not treat the artifact's OWNER as an editor, so the `UserID` check below would
     * remain regardless and the owner half would still live in two places. Second, and decisive:
     * `PermissionEngine.CheckPermission` returns `Allowed: false` with "Unknown permission domain"
     * when its domain is not loaded, and this path's response to a denial is a SILENT fallback to
     * creating a new artifact. A deployment that has not synced `metadata/permission-domains` — or
     * any caller that reaches the runner before `PermissionEngine.Config()` — would therefore stop
     * versioning for every legitimate editor, with nothing in the logs to say why. A direct query
     * has no such dependency on engine state. As of this writing nothing server-side calls
     * `PermissionEngine` or runs its `Config()`: its callers are Explorer's Permissions dashboard,
     * the Sharing Center, and the integration test suite. (`Lists/server`,
     * `Communication/notifications` and the MJCoreEntities entity extensions call
     * `ResourcePermissionEngine`, a different class over `MJ: Resource Permissions`.)
     *
     * The cost of that choice is drift: this is a third answer to "can this user edit this
     * artifact", alongside the provider and `ng-conversations`' `artifact-permission.service.ts`.
     * **If artifact sharing grows a new grant shape — role grantees, `SupportsDeny`, cascade from
     * collections — this method must be updated with the provider.** Revisit the delegation once
     * `PermissionEngine` is routinely configured server-side. The cleaner precondition is upstream:
     * `CollectionPermissionProvider` already treats a collection's owner as a synthetic full-access
     * grantee, and the same treatment in `ArtifactPermissionProvider` would make it a complete
     * answer, at which point this method should delegate to `CheckPermission(..., 'Update')`
     * outright rather than compose an owner check around it.
     *
     * @param plan - The `version` plan to vet.
     * @param contextUser - User the run executes as.
     * @param md - Provider for the lookups.
     * @param agentName - Agent name, for log lines.
     * @param rejectedIds - Ids already rejected on a higher rung; mutated with any new rejection so
     *   the same id cannot be re-admitted further down the ladder.
     * @returns The vetted plan with a trimmed id, or `null` to fall back.
     */
    protected async VetArtifactVersionTarget(
        plan: Extract<ArtifactTargetPlan, { kind: 'version' }>,
        contextUser: UserInfo,
        md: IMetadataProvider,
        agentName: string | undefined,
        rejectedIds: Set<string>,
        originLabel?: string
    ): Promise<Extract<ArtifactTargetPlan, { kind: 'version' }> | null> {
        const origin = originLabel
            ?? (plan.source === 'directive' ? `artifact directive from agent "${agentName}"` : 'sourceArtifactId');

        if (typeof plan.artifactId !== 'string' || !IsValidUUID(plan.artifactId)) {
            LogError(`Ignoring ${origin}: "${AgentRunner.describeUntrustedValue(plan.artifactId)}" is not a valid artifact ID`);
            return null;
        }
        const artifactId = plan.artifactId.trim();

        if (rejectedIds.has(artifactId.toLowerCase())) {
            LogError(`Ignoring ${origin}: artifact ${artifactId} was already rejected for this run`);
            return null;
        }

        const reject = (reason: string): null => {
            rejectedIds.add(artifactId.toLowerCase());
            LogError(`Ignoring ${origin}: target artifact ${artifactId} ${reason} — falling back to create-new`);
            return null;
        };

        try {
            const perms = await ArtifactPermissionEngine.Instance.ResolvePermissions(
                md,
                artifactId,
                contextUser
            );
            if (perms.CanEdit) {
                return { ...plan, artifactId };
            }
            const reasonDetail = perms.Reason
                ? `user holds no CanEdit grant on it (${perms.Reason})`
                : 'user holds no CanEdit grant on it';
            return reject(reasonDetail);
        } catch (error) {
            // Fail closed: an unavailable lookup must not become an unchecked write.
            return reject(`could not be verified (${(error as Error)?.message ?? 'unknown error'})`);
        }
    }

    /**
     * Grants explicit `CanRead = true` on a newly forked artifact to the original source
     * artifact's owner, the conversation's owner, and every distinct conversation participant (`D3`).
     * Returns human-readable display names for any recipients whose grant could not be persisted
     * (never raw user GUIDs).
     */
    private async grantForkedArtifactReadPermissions(
        md: IMetadataProvider,
        newArtifactId: string,
        sourceArtifactId: string,
        conversationDetailId: string | undefined,
        contextUser: UserInfo
    ): Promise<string[]> {
        const failedRecipients: string[] = [];
        const recipientByNormId = new Map<string, string>();
        const displayNameByNormId = new Map<string, string>();
        try {
            const rv = RunView.FromMetadataProvider(md);
            const addRecipient = (
                candidateUserId: string | null | undefined,
                candidateDisplayName?: string | null
            ): void => {
                const trimmed = (candidateUserId ?? '').trim();
                if (!trimmed || UUIDsEqual(trimmed, contextUser.ID)) {
                    return;
                }
                const norm = NormalizeUUID(trimmed);
                if (!recipientByNormId.has(norm)) {
                    recipientByNormId.set(norm, trimmed);
                }
                const cleanDisplay = (candidateDisplayName ?? '').trim();
                if (cleanDisplay && !displayNameByNormId.has(norm)) {
                    displayNameByNormId.set(norm, cleanDisplay);
                }
            };

            const sourceArtRes = await rv.RunView<{ ID: string; UserID?: string | null; User?: string | null }>(
                {
                    EntityName: 'MJ: Artifacts',
                    ExtraFilter: `ID='${EscapeSQLString(sourceArtifactId)}'`,
                    Fields: ['ID', 'UserID', 'User'],
                    MaxRows: 1,
                    SkipTotalRowCount: true,
                    ResultType: 'simple'
                },
                contextUser
            );
            if (sourceArtRes.Success && sourceArtRes.Results?.length) {
                addRecipient(sourceArtRes.Results[0].UserID, sourceArtRes.Results[0].User);
            }

            if (conversationDetailId && IsValidUUID(conversationDetailId)) {
                const detailRes = await rv.RunView<{ ID: string; ConversationID?: string | null }>(
                    {
                        EntityName: 'MJ: Conversation Details',
                        ExtraFilter: `ID='${EscapeSQLString(conversationDetailId.trim())}'`,
                        Fields: ['ID', 'ConversationID'],
                        MaxRows: 1,
                        SkipTotalRowCount: true,
                        ResultType: 'simple'
                    },
                    contextUser
                );
                const convId = detailRes.Success ? detailRes.Results?.[0]?.ConversationID?.trim() : undefined;
                if (convId && IsValidUUID(convId)) {
                    const safeConvId = EscapeSQLString(convId);
                    const participantPageSize = 500;
                    const maxParticipantPages = 100;
                    const fetchAllParticipantRows = async (): Promise<
                        Array<{ UserID?: string | null; User?: string | null }>
                    > => {
                        const collected: Array<{ UserID?: string | null; User?: string | null }> = [];
                        let startRow = 0;
                        for (let page = 0; page < maxParticipantPages; page++) {
                            const pageRes = await rv.RunView<{ UserID?: string | null; User?: string | null }>(
                                {
                                    EntityName: 'MJ: Conversation Details',
                                    ExtraFilter: `ConversationID='${safeConvId}' AND UserID IS NOT NULL`,
                                    Fields: ['UserID', 'User'],
                                    OrderBy: '__mj_CreatedAt ASC, ID ASC',
                                    MaxRows: participantPageSize,
                                    StartRow: startRow,
                                    SkipTotalRowCount: true,
                                    ResultType: 'simple'
                                },
                                contextUser
                            );
                            if (!pageRes.Success) {
                                LogError(
                                    `Failed to query conversation participants for forked artifact ${newArtifactId} (conversation ${convId}): ${
                                        pageRes.ErrorMessage || 'RunView returned Success=false'
                                    }`
                                );
                                break;
                            }
                            const rows = Array.isArray(pageRes.Results) ? pageRes.Results : [];
                            collected.push(...rows);
                            if (rows.length < participantPageSize) {
                                break;
                            }
                            if (page === maxParticipantPages - 1 && rows.length === participantPageSize) {
                                LogError(
                                    `Participant paging reached the ${maxParticipantPages}-page (${
                                        maxParticipantPages * participantPageSize
                                    }-row) safety cap for conversation ${convId} while sharing forked artifact ${newArtifactId}.`
                                );
                            }
                            startRow += rows.length;
                        }
                        return collected;
                    };

                    const [convRes, participantRows] = await Promise.all([
                        rv.RunView<{ ID: string; UserID?: string | null; User?: string | null }>(
                            {
                                EntityName: 'MJ: Conversations',
                                ExtraFilter: `ID='${safeConvId}'`,
                                Fields: ['ID', 'UserID', 'User'],
                                MaxRows: 1,
                                SkipTotalRowCount: true,
                                ResultType: 'simple'
                            },
                            contextUser
                        ),
                        fetchAllParticipantRows()
                    ]);
                    if (convRes.Success && convRes.Results?.length) {
                        addRecipient(convRes.Results[0].UserID, convRes.Results[0].User);
                    }
                    for (const row of participantRows) {
                        addRecipient(row.UserID, row.User);
                    }
                }
            }

            const userByNormId = new Map<string, UserInfo>();
            const cachedUsers = UserCache.Instance.Users;
            if (Array.isArray(cachedUsers)) {
                for (const u of cachedUsers) {
                    if (u?.ID) {
                        userByNormId.set(NormalizeUUID(u.ID), u);
                    }
                }
            }

            const formatRecipientLabel = (normId: string): string => {
                const u = userByNormId.get(normId);
                const fromUser = u?.Name?.trim() || u?.Email?.trim();
                if (fromUser) {
                    return fromUser;
                }
                const fromRow = displayNameByNormId.get(normId);
                if (fromRow) {
                    return fromRow;
                }
                return 'participant';
            };

            for (const [normId, recipientUserId] of recipientByNormId.entries()) {
                try {
                    const perm = await md.GetEntityObject<MJArtifactPermissionEntity>(
                        'MJ: Artifact Permissions',
                        contextUser
                    );
                    perm.NewRecord();
                    perm.ArtifactID = newArtifactId;
                    perm.UserID = recipientUserId;
                    perm.CanRead = true;
                    perm.CanEdit = false;
                    perm.CanDelete = false;
                    perm.CanShare = false;
                    perm.SharedByUserID = contextUser.ID;
                    if (!(await perm.Save())) {
                        failedRecipients.push(formatRecipientLabel(normId));
                        LogError(
                            `Failed to grant CanRead on forked artifact ${newArtifactId} to user ${recipientUserId}: ${
                                perm.LatestResult?.CompleteMessage ||
                                perm.LatestResult?.Message ||
                                'Save() returned false'
                            }`
                        );
                    }
                } catch (saveErr) {
                    failedRecipients.push(formatRecipientLabel(normId));
                    LogError(
                        `Failed to grant CanRead on forked artifact ${newArtifactId} to user ${recipientUserId}: ${
                            saveErr instanceof Error ? saveErr.message : String(saveErr)
                        }`
                    );
                }
            }
        } catch (err) {
            LogError(
                `Failed to grant read visibility on forked artifact ${newArtifactId}: ${
                    err instanceof Error ? err.message : String(err)
                }`
            );
        }
        return failedRecipients;
    }

    /**
     * MIME type stamped on an agent payload version: its artifact type's `ContentType` when that is
     * concrete, `null` when it is empty or a wildcard (`image/*`, `text/*`), since a wildcard is not
     * a real MIME type.
     *
     * @param contentType - The artifact type's `ContentType`.
     * @returns The MIME type to store, or `null`.
     */
    public static PayloadVersionMimeType(contentType: string | null | undefined): string | null {
        const trimmed = contentType?.trim();
        if (!trimmed || trimmed.includes('*')) {
            return null;
        }
        return trimmed;
    }

    /**
     * Resolves the MIME type for a payload version from its artifact type (see
     * {@link PayloadVersionMimeType}). Never throws: a lookup failure leaves the MIME type empty
     * rather than failing the artifact.
     *
     * @param artifactTypeId - The artifact's `TypeID`, or `null` when unknown.
     * @param contextUser - User the run executes as.
     * @returns The MIME type to store, or `null`.
     */
    protected async ResolvePayloadVersionMimeType(artifactTypeId: string | null, contextUser: UserInfo): Promise<string | null> {
        if (!artifactTypeId) {
            return null;
        }
        try {
            await ArtifactMetadataEngine.Instance.Config(false, contextUser);
            const artifactType = ArtifactMetadataEngine.Instance.ArtifactTypes.find(t => UUIDsEqual(t.ID, artifactTypeId));
            return AgentRunner.PayloadVersionMimeType(artifactType?.ContentType);
        } catch (error) {
            LogError(`Could not resolve artifact type ${artifactTypeId} for payload version MIME type: ${(error as Error)?.message ?? 'unknown error'}`);
            return null;
        }
    }

    /**
     * Reads an existing artifact's `TypeID`. Never throws.
     *
     * @param artifactId - The artifact being versioned.
     * @param contextUser - User the run executes as.
     * @param provider - Optional provider for the lookup.
     * @returns The type id, or `null` when the artifact cannot be read.
     */
    protected async GetArtifactTypeIDForArtifact(artifactId: string, contextUser: UserInfo, provider?: IMetadataProvider): Promise<string | null> {
        try {
            const rv = RunView.FromMetadataProvider(provider || this._provider);
            const result = await rv.RunView<{ TypeID: string }>({
                EntityName: 'MJ: Artifacts',
                ExtraFilter: `ID='${AgentRunner.filterId(artifactId, 'GetArtifactTypeIDForArtifact artifactId')}'`,
                Fields: ['TypeID'],
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple'
            }, contextUser);
            return result.Success ? (result.Results?.[0]?.TypeID ?? null) : null;
        } catch (error) {
            LogError(`Error reading artifact type for ${artifactId}: ${(error as Error)?.message ?? 'unknown error'}`);
            return null;
        }
    }

    private static isRelatedSubAgentStep(step: { StepName?: string | null; InputData?: string | null }): boolean {
        if (typeof step.StepName === 'string' && step.StepName.startsWith('Execute Related Sub-Agent:')) {
            return true;
        }
        if (typeof step.InputData === 'string' && step.InputData.includes('relationshipType')) {
            try {
                const parsed = JSON.parse(step.InputData) as { relationshipType?: unknown };
                if (parsed?.relationshipType === 'related') {
                    return true;
                }
            } catch {
                // Ignore malformed InputData JSON
            }
        }
        return false;
    }

    /**
     * Creates the artifact header row. Name and description come from the agent's directive when
     * it supplied them (e.g. Skip's artifactRequest); otherwise the historical placeholder.
     */
    private async createArtifactHeader(
        md: IMetadataProvider,
        contextUser: UserInfo,
        agent: (typeof AIEngine.Instance.Agents)[number] | undefined,
        creationMode: string | undefined,
        directive: ArtifactDirective | undefined,
        payload?: AgentRunnerJsonValue | object,
        comments?: string,
        payloadArtifactTypeID?: string
    ): Promise<MJArtifactEntity> {
        const artifact = await md.GetEntityObject<MJArtifactEntity>('MJ: Artifacts', contextUser);

        const agentName = agent?.Name || 'Agent';
        // Both fields are model output: coerced, trimmed, and (for Name) clamped to its column so a
        // long or non-string title cannot fail validation and take the whole artifact down with it.
        artifact.Name = AgentRunner.safeDirectiveText(directive?.name, AgentRunner.ARTIFACT_NAME_MAX_LENGTH)
            || `${agentName} Payload - ${new Date().toLocaleString()}`;
        // Description is nvarchar(MAX), so there is no length to clamp to — only the type to check.
        artifact.Description = AgentRunner.safeDirectiveText(directive?.description)
            || `Payload returned by ${agentName}`;

        // Prefer a delegated sub-agent's payloadArtifactTypeID over the parent agent's
        // DefaultArtifactTypeID so router agents (e.g. Skip -> Data Answerer) don't overwrite
        // a specialist child's artifact type; otherwise infer Research Content when the payload
        // carries a non-empty report.html string.
        const payloadObj = (typeof payload === 'object' && payload !== null && !Array.isArray(payload))
            ? (payload as AgentRunnerJsonObject)
            : undefined;
        const reportObj = (typeof payloadObj?.report === 'object' && payloadObj.report !== null && !Array.isArray(payloadObj.report))
            ? (payloadObj.report as AgentRunnerJsonObject)
            : undefined;
        const hasReportHtml = typeof reportObj?.html === 'string' && reportObj.html.trim().length > 0;
        artifact.TypeID = payloadArtifactTypeID
            || (agent ? (SafeResolveEffectiveAgentProperties(agent)?.DefaultArtifactTypeID ?? agent.DefaultArtifactTypeID) : undefined)
            || (hasReportHtml ? AgentRunner.RESEARCH_CONTENT_ARTIFACT_TYPE_ID : AgentRunner.JSON_ARTIFACT_TYPE_ID);

        artifact.UserID = contextUser.ID;
        artifact.EnvironmentID = (contextUser as UserInfoWithEnvironment).EnvironmentID || MJEnvironmentEntityExtended.DefaultEnvironmentID;

        // Set visibility based on agent's ArtifactCreationMode
        if (creationMode === 'System Only') {
            artifact.Visibility = 'System Only';
            LogStatus(`Artifact marked as "System Only" per agent configuration`);
        } else {
            artifact.Visibility = 'Always';
        }
        if (comments) {
            artifact.Comments = comments;
        }

        await SaveEntityWithTransientRetry(artifact, 'Failed to save artifact', {
            OperationLabel: `save artifact header ("${artifact.Name}")`,
        });
        return artifact;
    }

    /**
     * Generates a conversation name and description using the "Name Conversation" AI prompt.
     * Same approach as UI - uses AI to create a meaningful title and description from the first user message.
     * Falls back to null if prompt not found or execution fails (caller will use fallback).
     *
     * @param userMessage - The first user message to base the name on
     * @param contextUser - User context for prompt execution
     * @param credentials - The run's configuration, runtime keys and credential scope, so naming runs
     *   on the same credentials as the agent run it names
     * @returns Generated conversation name and description, or null if generation failed
     * @private
     */
    private async generateConversationName(
        userMessage: string,
        contextUser: UserInfo,
        provider?: IMetadataProvider,
        credentials?: Pick<ExecuteAgentParams, 'configurationId' | 'apiKeys' | 'CredentialScope'>
    ): Promise<{ name: string; description: string } | null> {
        try {
            // Import AIPromptRunner, AIPromptParams, and AIEngine
            const { AIPromptRunner } = await import('@memberjunction/ai-prompts');
            const { AIPromptParams } = await import('@memberjunction/ai-core-plus');
            const { AIEngine } = await import('@memberjunction/aiengine');

            // Ensure AIEngine is configured
            await AIEngine.Instance.Config(false, contextUser);

            // Find the "Name Conversation" prompt (same as UI)
            const prompt = AIEngine.Instance.Prompts.find(p => p.Name === 'Name Conversation');
            if (!prompt) {
                LogStatus('Name Conversation prompt not found - using fallback naming');
                return null;
            }

            // Execute the prompt using AIPromptRunner
            const promptParams = new AIPromptParams();
            promptParams.prompt = prompt;
            promptParams.contextUser = contextUser;
            promptParams.UserID = ResolvePromptRunUserID({ ContextUser: contextUser }) ?? undefined;
            promptParams.conversationMessages = [{ role: 'user', content: userMessage }];
            promptParams.provider = provider || this._provider;
            promptParams.configurationId = credentials?.configurationId;
            promptParams.apiKeys = credentials?.apiKeys;
            promptParams.CredentialScope = credentials?.CredentialScope;

            const runner = new AIPromptRunner();
            const result = await runner.ExecutePrompt(promptParams);

            if (result && result.success && result.result) {
                // Try to parse the result as JSON to extract name and description
                const parsed = typeof result.result === 'string'
                    ? JSON.parse(result.result)
                    : result.result;

                const { name, description } = parsed;
                if (name) {
                    LogStatus(`Generated conversation name via AI: "${name}" with description: "${description || ''}"`);
                    return {
                        name,
                        description: description || ''
                    };
                }
            }

            return null;
        } catch (error) {
            LogError(`Error generating conversation name: ${(error as Error).message}`);
            return null;
        }
    }

    /**
     * Saves media outputs to AIAgentRunMedia table for permanent storage.
     * Creates a record for each media output promoted during agent execution.
     * All items in the array are saved.
     *
     * @param agentRunId - The ID of the agent run
     * @param mediaOutputs - Array of media outputs to save
     * @param contextUser - User context for the operation
     * @param provider - Optional metadata provider for multi-provider support
     * @param resolvedStorageAccountId - Optional pre-resolved storage account ID from the agent's resolution chain
     * @returns Array of saved AIAgentRunMedia IDs
     * @since 3.1.0
     *
     * @example
     * ```typescript
     * const runner = new AgentRunner();
     * const mediaIds = await runner.SaveAgentRunMedia(
     *     agentResult.agentRun.ID,
     *     agentResult.mediaOutputs,
     *     currentUser
     * );
     * console.log(`Saved ${mediaIds.length} media outputs`);
     * ```
     */
    public async SaveAgentRunMedia(
        agentRunId: string,
        mediaOutputs: MediaOutput[] | undefined,
        contextUser: UserInfo,
        provider?: IMetadataProvider,
        resolvedStorageAccountId?: string
    ): Promise<string[]> {
        if (!mediaOutputs || mediaOutputs.length === 0) {
            return [];
        }

        const mediaToSave = mediaOutputs;

        const savedIds: string[] = [];
        const md = provider || this._provider;

        try {
            try {
                await FileStorageEngine.Instance.Config(false, contextUser, md);
            } catch (configError) {
                LogError(`SaveAgentRunMedia: failed to configure FileStorageEngine, falling back to inline: ${(configError as Error).message}`);
            }

            // Use AIEngine's cached modalities instead of a fresh DB call
            const aiEngine = AIEngine.Instance;

            for (let i = 0; i < mediaToSave.length; i++) {
                const mediaOutput = mediaToSave[i];

                try {
                    const mediaEntity = await md.GetEntityObject<MJAIAgentRunMediaEntity>(
                        'MJ: AI Agent Run Medias',
                        contextUser
                    );

                    mediaEntity.AgentRunID = agentRunId;

                    // Link to source prompt run media if this was promoted
                    if (mediaOutput.promptRunMediaId) {
                        mediaEntity.SourcePromptRunMediaID = mediaOutput.promptRunMediaId;
                    }

                    // Get modality ID from cached engine data
                    const modality = aiEngine.GetModalityByName(mediaOutput.modality);
                    if (modality) {
                        mediaEntity.ModalityID = modality.ID;
                    } else {
                        LogError(`Unknown modality: ${mediaOutput.modality}`);
                        continue;
                    }

                    mediaEntity.MimeType = mediaOutput.mimeType;

                    // Upload to MJStorage when configured (or fall back to InlineData) if NOT from prompt run media
                    if (!mediaOutput.promptRunMediaId && mediaOutput.data) {
                        const extension = this.getMimeTypeExtension(mediaOutput.mimeType);
                        const fileName = mediaOutput.label || `${mediaOutput.modality.toLowerCase()}_${i + 1}.${extension}`;
                        const estimatedSizeBytes = Math.ceil(mediaOutput.data.length * 0.75);
                        const fileId = mediaOutput.fileId ?? await this.uploadToStorageIfConfigured(
                            mediaOutput.data,
                            fileName,
                            mediaOutput.mimeType,
                            contextUser,
                            resolvedStorageAccountId,
                            md,
                            'SaveAgentRunMedia'
                        );
                        if (fileId) {
                            mediaEntity.FileID = fileId;
                            mediaEntity.FileName = fileName;
                            mediaEntity.FileSizeBytes = estimatedSizeBytes;
                            mediaOutput.fileId = fileId;
                        } else {
                            mediaEntity.InlineData = mediaOutput.data;
                        }
                    } else if (!mediaOutput.promptRunMediaId && mediaOutput.fileId) {
                        const extension = this.getMimeTypeExtension(mediaOutput.mimeType);
                        const fileName = mediaOutput.label || `${mediaOutput.modality.toLowerCase()}_${i + 1}.${extension}`;
                        mediaEntity.FileID = mediaOutput.fileId;
                        mediaEntity.FileName = fileName;
                    }

                    // Set dimensions if available
                    if (mediaOutput.width) {
                        mediaEntity.Width = mediaOutput.width;
                    }
                    if (mediaOutput.height) {
                        mediaEntity.Height = mediaOutput.height;
                    }
                    if (mediaOutput.durationSeconds) {
                        mediaEntity.DurationSeconds = mediaOutput.durationSeconds;
                    }

                    // Set label and metadata
                    if (mediaOutput.label) {
                        mediaEntity.Label = mediaOutput.label;
                    }
                    if (mediaOutput.metadata) {
                        mediaEntity.Metadata = JSON.stringify(mediaOutput.metadata);
                    }

                    // Set description if available
                    if (mediaOutput.description) {
                        mediaEntity.Description = mediaOutput.description;
                    }

                    mediaEntity.DisplayOrder = i;

                    const saved = await mediaEntity.Save();
                    if (saved) {
                        savedIds.push(mediaEntity.ID);
                        LogStatus(`Saved AIAgentRunMedia: ${mediaEntity.ID} (${mediaOutput.modality})`);
                    } else {
                        LogError(`Failed to save AIAgentRunMedia: ${mediaEntity.LatestResult?.Message}`);
                    }
                } catch (mediaError) {
                    LogError(`Error saving media output ${i}: ${(mediaError as Error).message}`);
                }
            }

            LogStatus(`Saved ${savedIds.length} of ${mediaToSave.length} media outputs for agent run ${agentRunId}`);
            return savedIds;

        } catch (error) {
            LogError(`Error in SaveAgentRunMedia: ${(error as Error).message}`);
            return savedIds;
        }
    }

    // ── Media artifact creation ─────────────────────────────────────────────────

    /**
     * Determines whether a media output's bytes are already embedded inside the agent's
     * output payload (which is serialized into the report artifact by
     * {@link ProcessAgentArtifacts}).
     *
     * WHY: agents like the research agent write a report (e.g. `report.html`) that inlines
     * a generated image as a base64 data URL (`<img src="data:image/png;base64,…">`). That
     * same image ALSO arrives on `agentResult.mediaOutputs`, so creating a standalone media
     * artifact for it would duplicate the image — once inside the report, once as its own
     * card. When the media is provably embedded in the payload we skip the standalone
     * artifact. Media that is NOT in the payload (e.g. Sage → Generate Image, where the
     * image is the deliverable) is left alone and still persists as its own artifact.
     *
     * The check is purely in-memory (no DB query): we look for a representative chunk of the
     * media's base64 bytes inside the already-serialized payload string. base64 blobs are
     * large, so matching a fixed-length prefix is both cheap and robust against the payload
     * wrapping the data in a `data:<mime>;base64,` prefix.
     *
     * @param media - The media output under consideration
     * @param payloadStr - The agent payload pre-serialized via JSON.stringify (caller-cached)
     * @returns true if the media bytes appear in the payload, false otherwise
     */
    private isMediaEmbeddedInPayload(media: MediaOutput, payloadStr: string): boolean {
        if (!payloadStr || !media.data) {
            return false;
        }

        // Strip any data-URL prefix so the needle is raw base64 — the payload may store the
        // image either as a bare base64 string or wrapped in a data URL; the base64 body is
        // common to both forms.
        const rawBase64 = media.data.replace(/^data:[^;]+;base64,/, '');

        // A fixed-length prefix is plenty to identify a specific base64 blob without scanning
        // the entire (potentially multi-MB) string for an exact full-length match.
        const needle = rawBase64.slice(0, 256);
        if (needle.length === 0) {
            return false;
        }

        return payloadStr.includes(needle);
    }

    /**
     * Creates `MJ: Artifact` + `MJ: Artifact Version` + `MJ: Conversation Detail Artifact`
     * junction records for agent-produced media outputs (images, audio, video).
     *
     * Replaces the deprecated `CreateConversationMediaAttachments` path which wrote to
     * the `MJ: Conversation Detail Attachments` table (then auto-paired to an artifact
     * via the server-side hook). Writing artifacts directly removes the deprecated-entity
     * dependency and the redundant dual-write.
     *
     * Reuses {@link createArtifactWithVersion} — the same helper that `ProcessFileArtifacts`
     * uses — so artifact creation logic (MIME resolution, transaction wrapping, junction
     * linking) lives in exactly one place.
     *
     * @param conversationDetailId - The conversation detail to link artifacts to
     * @param mediaOutputs - Media outputs to persist as artifacts
     * @param contextUser - User context for DB operations
     * @param provider - Optional metadata provider for multi-provider support
     * @param resolvedStorageAccountId - Pre-resolved storage account from the agent's resolution
     *   chain. Optional, and optional on purpose: this is a public method, and callers that
     *   predate storage-backed media keep working — omitting it just falls back to the first
     *   active account inside {@link uploadBase64ToStorage}.
     *
     * @since 5.38.0
     */
    public async CreateMediaArtifacts(
        conversationDetailId: string,
        mediaOutputs: MediaOutput[],
        contextUser: UserInfo,
        provider?: IMetadataProvider,
        resolvedStorageAccountId?: string
    ): Promise<void> {
        if (!mediaOutputs || mediaOutputs.length === 0) {
            return;
        }

        // BOTH engines, as ProcessFileArtifacts does. FileStorageEngine reports zero accounts
        // until it has loaded, so checking HasStorageAccounts without configuring it first reads
        // an empty cache and silently routes every media artifact inline — indistinguishable from
        // a deployment that genuinely has no storage.
        const md = provider || this._provider;
        await Promise.all([
            ArtifactMetadataEngine.Instance.Config(false, contextUser),
            FileStorageEngine.Instance.Config(false, contextUser, md),
        ]);
        let successCount = 0;

        for (let i = 0; i < mediaOutputs.length; i++) {
            const media = mediaOutputs[i];

            try {
                const extension = this.getMimeTypeExtension(media.mimeType);
                const fileName = media.label || `${media.modality.toLowerCase()}_${i + 1}.${extension}`;
                const estimatedSizeBytes = media.data
                    ? Math.ceil(media.data.length * 0.75)
                    : undefined;

                // Reuse fileId when SaveAgentRunMedia already uploaded the bytes to MJStorage;
                // otherwise upload when a storage account is configured, exactly as ProcessFileArtifacts
                // does for file outputs.
                const fileId = media.fileId ?? (media.data
                    ? await this.uploadToStorageIfConfigured(
                          media.data, fileName, media.mimeType, contextUser, resolvedStorageAccountId, md, 'CreateMediaArtifacts')
                    : undefined);

                if (fileId) {
                    await this.createFileArtifact(
                        fileId, media.mimeType, fileName, estimatedSizeBytes, conversationDetailId, contextUser, md, true,
                        `media ${media.modality}`);
                } else {
                    await this.createArtifactWithVersion({
                        mimeType: media.mimeType,
                        fileName,
                        sizeBytes: estimatedSizeBytes,
                        conversationDetailId,
                        contextUser,
                        provider: md,
                        acceptUnregisteredFiles: true,
                        label: `media ${media.modality}`,
                        setVersionFields: (version) => {
                            // DecideInlineStorage applies consistent text-vs-binary storage
                            // decisions across all artifact creation paths: for media it wraps
                            // the base64 in a data URL; for text-y MIMEs it decodes to UTF-8.
                            if (media.data) {
                                const stored = DecideInlineStorage(media.mimeType, media.data);
                                version.ContentMode = stored.contentMode;
                                version.Content = stored.content;
                            }
                        }
                    });
                }

                successCount++;
            } catch (error) {
                LogError(`Error creating media artifact ${i} (${media.modality}): ${(error as Error).message}`);
            }
        }

        LogStatus(`Created ${successCount} of ${mediaOutputs.length} media artifact(s) for detail ${conversationDetailId}`);
    }

    /**
     * Uploads bytes to MJStorage when a storage account is configured, returning the new
     * `MJ: Files` ID — or `undefined` to tell the caller to store the bytes inline.
     *
     * The single home of the storage-or-inline contract for every artifact this runner creates,
     * file outputs and media alike. Deliberately never throws: delivery must not fail because
     * storage is unavailable, so an upload error degrades to inline with a log line.
     *
     * @param logPrefix - Names the calling path in the log so an operator can tell which kind of
     *   artifact fell back, without the two paths carrying separate copies of this logic.
     */
    private async uploadToStorageIfConfigured(
        base64Data: string,
        fileName: string,
        mimeType: string,
        contextUser: UserInfo,
        resolvedStorageAccountId: string | undefined,
        provider: IMetadataProvider,
        logPrefix: string
    ): Promise<string | undefined> {
        if (!FileStorageEngine.Instance.HasStorageAccounts) {
            LogStatus(`${logPrefix}: no storage accounts configured for "${fileName}", storing inline`);
            return undefined;
        }
        try {
            return await this.uploadBase64ToStorage(
                base64Data, fileName, mimeType, contextUser, resolvedStorageAccountId, provider);
        } catch (storageError) {
            LogStatus(`${logPrefix}: storage upload failed for "${fileName}", storing inline: ${(storageError as Error).message}`);
            return undefined;
        }
    }

    // ── File artifact processing ───────────────────────────────────────────────

    /**
     * Creates MJ: Artifact records for file outputs collected during agent execution.
     * Reads directly from `ExecuteAgentResult.fileOutputs` — no DB query needed.
     *
     * Called automatically by RunAgentInConversation after the agent completes.
     *
     * @param fileOutputs - File outputs collected by BaseAgent during action execution
     * @param conversationDetailId - The conversation detail to link artifacts to
     * @param contextUser - User context for DB operations
     * @param resolvedStorageAccountId - Pre-resolved FileStorageAccount ID from the agent's
     *   hierarchical resolution chain (Runtime → Agent → Category → Type → fallback).
     *   When provided, uploads use this specific account instead of picking the first active one.
     */
    public async ProcessFileArtifacts(
        fileOutputs: FileOutputRef[],
        conversationDetailId: string,
        contextUser: UserInfo,
        resolvedStorageAccountId?: string,
        provider?: IMetadataProvider,
        acceptUnregisteredFiles?: boolean
    ): Promise<CreatedArtifactInfo[]> {
        if (fileOutputs.length === 0) return [];

        const md = provider || this._provider;
        const acceptUnregistered = acceptUnregisteredFiles ?? false;

        // Hoist engine configs before parallel processing
        await Promise.all([
            ArtifactMetadataEngine.Instance.Config(false, contextUser),
            FileStorageEngine.Instance.Config(false, contextUser, md),
        ]);

        const created = await Promise.all(
            fileOutputs.map(fo => this.processFileOutput(fo, conversationDetailId, contextUser, resolvedStorageAccountId, md, acceptUnregistered))
        );
        // Entries are undefined only for outputs whose creation failed (logged above), so the
        // caller sees exactly the artifacts that exist.
        return created.filter((info): info is CreatedArtifactInfo => info != null);
    }

    /** Uploads or resolves a single file output and creates the artifact records.
     *  Falls back to inline base64 artifact if storage is unavailable or upload fails. */
    private async processFileOutput(
        fo: FileOutputRef,
        conversationDetailId: string,
        contextUser: UserInfo,
        resolvedStorageAccountId: string | undefined,
        provider: IMetadataProvider,
        acceptUnregisteredFiles: boolean
    ): Promise<CreatedArtifactInfo | undefined> {
        try {
            if (fo.fileId) {
                // File already in storage — create file-backed artifact
                return await this.createFileArtifact(fo.fileId, fo.mimeType, fo.fileName, fo.sizeBytes, conversationDetailId, contextUser, provider, acceptUnregisteredFiles, 'file', fo.visibility);
            }

            const fileId = await this.uploadToStorageIfConfigured(
                fo.fileData!, fo.fileName, fo.mimeType, contextUser, resolvedStorageAccountId, provider, 'ProcessFileArtifacts');
            return fileId
                ? await this.createFileArtifact(fileId, fo.mimeType, fo.fileName, fo.sizeBytes, conversationDetailId, contextUser, provider, acceptUnregisteredFiles, 'file', fo.visibility)
                : await this.createInlineFileArtifact(fo.fileData!, fo.mimeType, fo.fileName, fo.sizeBytes, conversationDetailId, contextUser, provider, acceptUnregisteredFiles, fo.visibility);
        } catch (error) {
            LogError(`ProcessFileArtifacts: failed for "${fo.fileName}": ${(error as Error).message}`);
            return undefined;
        }
    }

    /**
     * Uploads base64-encoded file content to MJStorage and creates an MJ: Files record.
     * Returns the new MJ: Files record ID.
     *
     * @param resolvedStorageAccountId - Pre-resolved account from the agent's storage resolution chain.
     *   When provided, uploads to this specific account. Otherwise falls back to the first active account.
     */
    private async uploadBase64ToStorage(
        base64Data: string,
        fileName: string,
        mimeType: string,
        contextUser: UserInfo,
        resolvedStorageAccountId: string | undefined,
        provider: IMetadataProvider
    ): Promise<string> {
        const result = await FileStorageEngine.Instance.UploadFile({
            content: Buffer.from(base64Data, 'base64'),
            fileName,
            mimeType,
            contextUser,
            storageAccountId: resolvedStorageAccountId,
            provider
        });
        return result.FileID;
    }

    /**
     * Shared logic for creating an artifact + version + conversation detail link in a single
     * transaction. The caller provides a callback to set the version-specific fields (file-backed
     * vs. inline content).
     */
    private async createArtifactWithVersion(
        params: {
            mimeType: string;
            fileName: string;
            sizeBytes: number | undefined;
            conversationDetailId: string;
            contextUser: UserInfo;
            provider: IMetadataProvider;
            /** Whether to fall back to the Generic Binary artifact type when MIME has no exact match. */
            acceptUnregisteredFiles: boolean;
            /** Callback to set version-specific fields (ContentMode, FileID/Content, etc.) */
            setVersionFields: (version: MJArtifactVersionEntity) => void;
            /** The artifact's Visibility; `Always` when the caller says nothing. */
            visibility?: MJArtifactEntity['Visibility'];
            /** Label for log/error messages (e.g. 'file' or 'inline file') */
            label: string;
        }
    ): Promise<CreatedArtifactInfo> {
        const { mimeType, fileName, sizeBytes, conversationDetailId, contextUser, provider, acceptUnregisteredFiles, setVersionFields, label, visibility } = params;

        // Resolve the artifact type using the wildcard-aware resolver with an
        // extension hint for application/octet-stream uploads.
        const fileExtension = fileName.includes('.') ? fileName.split('.').pop() : undefined;
        const artifactType = ArtifactMetadataEngine.Instance.GetArtifactTypeByMimeType(mimeType, fileExtension);

        let artifactTypeId: string;
        if (artifactType) {
            artifactTypeId = artifactType.ID;
        } else if (acceptUnregisteredFiles) {
            // Per-agent opt-in: resolve to the Generic Binary fallback.
            const genericBinary = ArtifactMetadataEngine.Instance.ArtifactTypes.find(
                t => t.Name === 'Generic Binary'
            );
            if (!genericBinary) {
                throw new Error(
                    `Cannot create artifact for ${label} "${fileName}": MIME type "${mimeType}" is not registered and the Generic Binary fallback type is missing from the artifact registry.`
                );
            }
            LogStatus(`ProcessFileArtifacts: no exact ArtifactType for MIME "${mimeType}"; resolving to Generic Binary fallback (agent has AcceptUnregisteredFiles=true).`);
            artifactTypeId = genericBinary.ID;
        } else {
            throw new Error(
                `Cannot create artifact for ${label} "${fileName}": MIME type "${mimeType}" is not supported. ` +
                `Register an Artifact Type for this MIME, or set AcceptUnregisteredFiles=true on this agent to use the Generic Binary fallback.`
            );
        }

        const persisted = await PersistArtifactWithVersionResilient({
            ArtifactTypeId: artifactTypeId,
            MimeType: mimeType,
            FileName: fileName,
            SizeBytes: sizeBytes,
            ConversationDetailId: conversationDetailId,
            ContextUser: contextUser,
            Provider: provider,
            SetVersionFields: setVersionFields,
            Visibility: visibility,
            Label: label,
        });
        return {
            artifactId: persisted.ArtifactId,
            versionId: persisted.VersionId,
            versionNumber: persisted.VersionNumber,
        };
    }

    /**
     * Creates a file-backed artifact (version references a FileID in MJStorage). `label` names the
     * thing being stored in diagnostics ("file", "media Image") so a failure reads as specifically as
     * the inline path's would.
     */
    private async createFileArtifact(
        fileId: string,
        mimeType: string,
        fileName: string,
        sizeBytes: number | undefined,
        conversationDetailId: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        acceptUnregisteredFiles: boolean,
        label: string = 'file',
        visibility?: MJArtifactEntity['Visibility']
    ): Promise<CreatedArtifactInfo> {
        return this.createArtifactWithVersion({
            mimeType, fileName, sizeBytes, conversationDetailId, contextUser, provider, acceptUnregisteredFiles, visibility,
            label,
            setVersionFields: (version) => {
                version.ContentMode = 'File';
                version.FileID = fileId;
            }
        });
    }

    /** Creates an inline artifact (version stores base64 data URL directly, no MJStorage). */
    private async createInlineFileArtifact(
        base64Data: string,
        mimeType: string,
        fileName: string,
        sizeBytes: number | undefined,
        conversationDetailId: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        acceptUnregisteredFiles: boolean,
        visibility?: MJArtifactEntity['Visibility']
    ): Promise<CreatedArtifactInfo> {
        return this.createArtifactWithVersion({
            mimeType, fileName, sizeBytes, conversationDetailId, contextUser, provider, acceptUnregisteredFiles, visibility,
            label: 'inline file',
            setVersionFields: (version) => {
                version.ContentMode = 'Text';
                version.Content = `data:${mimeType};base64,${base64Data}`;
            }
        });
    }

    /**
     * Gets file extension from MIME type
     * @private
     */
    private getMimeTypeExtension(mimeType: string): string {
        const mimeToExt: Record<string, string> = {
            'image/png': 'png',
            'image/jpeg': 'jpg',
            'image/jpg': 'jpg',
            'image/gif': 'gif',
            'image/webp': 'webp',
            'audio/mp3': 'mp3',
            'audio/mpeg': 'mp3',
            'audio/wav': 'wav',
            'audio/ogg': 'ogg',
            'video/mp4': 'mp4',
            'video/webm': 'webm',
            'video/ogg': 'ogv'
        };
        return mimeToExt[mimeType.toLowerCase()] || 'bin';
    }

    /**
     * Returning-visitor memory scope (RV3, text/conversation path). Derives the agent's primary memory
     * scope from a conversation's returning-visitor fields when the caller supplied none:
     *
     *   - linked visitor    → `(LinkedEntityID's entity name, LinkedRecordID)`
     *   - linked anonymous  → `("MJ: Conversations", LastConversationID)`
     *   - ordinary chat     → leaves scope unset (no behavior change)
     *
     * Mutates `params.PrimaryScopeEntityName` / `params.PrimaryScopeRecordID`, which `BaseAgent` already
     * threads into note injection. An explicit caller-supplied scope always wins. Best-effort — a failure
     * here never blocks the agent run (the visitor just gets no prior context this turn).
     *
     * HOT-PATH GUARD: this only ever applies to a public web-widget GUEST session that has
     * returning-visitor remembering turned on — those (and only those) carry a `ReturningVisitorContext`
     * lifted from the verified session token. Every ordinary agent run has no such context, so we bail
     * BEFORE touching the database and add zero latency to the common path (no conversation Load on the
     * hot path). Only the widget-guest case pays the one extra read, which is correct since the
     * conversation is the source of truth for an identity that may have been resolved mid-session.
     */
    private async applyReturningVisitorMemoryScope<C>(
        params: ExecuteAgentParams<C>,
        conversationId: string,
        contextUser: UserInfo,
        md: IMetadataProvider
    ): Promise<void> {
        try {
            // Gate 1 (cheap, in-memory): not a returning-visitor widget guest → nothing to do, no DB read.
            if (!contextUser?.ReturningVisitorContext) {
                return;
            }
            // Gate 2: need a conversation to read from, and an explicit caller scope always wins — a data scope only when
            // the run will honour it (TrustReservedRunData; BaseAgent.Execute drops it otherwise).
            const runData = WithAgentRunDataTrustApplied(params).Params.data;
            if (!conversationId || params.PrimaryScopeRecordID || (runData?.PrimaryScopeRecordID as string | undefined)) {
                return;
            }
            const convo = await md.GetEntityObject<MJConversationEntity>('MJ: Conversations', contextUser);
            if (!(await convo.Load(conversationId))) {
                return;
            }
            let entityName: string | undefined;
            let recordId: string | undefined;
            if (convo.LinkedEntityID && convo.LinkedRecordID) {
                entityName = md.Entities.find((e) => UUIDsEqual(e.ID, convo.LinkedEntityID!))?.Name;
                recordId = convo.LinkedRecordID;
            } else if (convo.LastConversationID) {
                entityName = 'MJ: Conversations';
                recordId = convo.LastConversationID;
            }
            if (entityName && recordId) {
                params.PrimaryScopeEntityName = entityName;
                params.PrimaryScopeRecordID = recordId;
                LogStatusEx({
                    message: `derived memory scope ${entityName}/${recordId} for conversation ${conversationId}`,
                    category: 'ReturningVisitor',
                    verboseOnly: true
                });
            }
        } catch (e) {
            LogError(`[ReturningVisitor] failed to derive memory scope for conversation ${conversationId}: ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    /**
     * Hydrates `inputArtifacts` for a conversation-linked run that is not already carrying them.
     *
     * `RunAgentInConversation` gathers a conversation's artifacts before delegating to `RunAgent`,
     * but every OTHER caller of `RunAgent` — anything that holds a `conversationDetailId` /
     * `conversationId` and calls the runner directly — got an artifact-BLIND agent. BaseAgent gates
     * both the `## Available Artifacts` manifest and the artifact tools on `params.inputArtifacts`,
     * so with nothing set the model is never told the attachment exists and cannot call a tool
     * against it. Nothing errors; the agent just silently answers without the artifact.
     *
     * Found during the 6.1 release: IT57's nine artifact-tool checks all failed this way, eight of
     * them reporting `model-noncompliance:` for a manifest the model was never shown. The guarantee
     * must not depend on which entry point the caller picked.
     *
     * Free on the `RunAgentInConversation` path: that flow always sets `inputArtifacts` (to `[]`
     * when the conversation has none), so `undefined` here means "nobody has looked yet" and no
     * conversation is ever scanned twice.
     */
    private async hydrateConversationArtifacts<C>(params: ExecuteAgentParams<C>): Promise<ExecuteAgentParams<C>> {
        // Callers that already resolved artifacts (RunAgentInConversation, BaseAgent sub-agent
        // delegation) pass `inputArtifacts` (at least `[]`), avoiding duplicate DB scans while
        // callers that pass `parentRun` with `inputArtifacts: undefined` (e.g. realtime delegation
        // without client artifact summaries) still scan the conversation.
        if (params.inputArtifacts !== undefined || !params.contextUser) {
            return params;
        }
        const conversationId = await this.resolveConversationId(params);
        if (!conversationId) {
            return params;
        }
        const inputArtifacts = await this.gatherConversationArtifacts(conversationId, params.contextUser, params.ConversationHistoryFrom, params.ConversationBranchID, params.provider);
        return inputArtifacts.length > 0 ? { ...params, inputArtifacts } : params;
    }

    /**
     * The conversation a run belongs to, preferring the caller-supplied ID and falling back to a
     * single load of the conversation detail. Returns undefined when the run is not conversation-linked.
     */
    private async resolveConversationId<C>(params: ExecuteAgentParams<C>): Promise<string | undefined> {
        if (params.conversationId) {
            return params.conversationId;
        }
        if (!params.conversationDetailId) {
            return undefined;
        }
        const md = params.provider || this._provider;
        const detail = await md.GetEntityObject<MJConversationDetailEntity>('MJ: Conversation Details', params.contextUser);
        return (await detail.Load(params.conversationDetailId)) ? detail.ConversationID : undefined;
    }

    /**
     * Gathers the artifacts on the run's branch path of a conversation (both artifact-system
     * records and uploaded file attachments) so the ArtifactToolManager can make them available
     * to the agent as input artifacts.
     *
     * @param historyFrom The run's history floor (`ExecuteAgentParams.ConversationHistoryFrom`).
     *   When set, only artifacts attached to messages written at or after it are gathered.
     * @param branchId The run's branch; only artifacts of messages on its path that no rerun
     *   replaced are gathered.
     */
    protected async gatherConversationArtifacts(
        conversationId: string,
        contextUser: UserInfo,
        historyFrom?: Date,
        branchId?: string | null,
        provider?: IMetadataProvider
    ): Promise<InputArtifact[]> {
        try {
            const effectiveProvider = provider ?? this._provider;
            const rv = RunView.FromMetadataProvider(effectiveProvider);
            const pathFilter = await ConversationEngine.BranchPathFilterFresh(conversationId, branchId, contextUser, effectiveProvider);

            // Get the IDs of the live conversation details on the run's branch path (from its floor, if the run has one)
            const details = await rv.RunView<{ ID: string }>(
                {
                    EntityName: 'MJ: Conversation Details',
                    ExtraFilter: ConversationEngine.LiveRowsFilter(historyFrom
                        ? `${pathFilter} AND ${ConversationEngine.HistoryFromFilter(historyFrom)}`
                        : pathFilter),
                    Fields: ['ID'],
                    ResultType: 'simple',
                },
                contextUser,
            );

            if (!details.Success || details.Results.length === 0) {
                return [];
            }

            const detailIds = details.Results.map((d) => EscapeSQLString(d.ID));

            // Get all artifact junctions for these conversation details
            const junctions = await rv.RunView<{ ID: string; ArtifactVersionID: string | null }>(
                {
                    EntityName: 'MJ: Conversation Detail Artifacts',
                    ExtraFilter: `ConversationDetailID IN ('${detailIds.join("','")}')`,
                    Fields: ['ID', 'ArtifactVersionID'],
                    ResultType: 'simple',
                },
                contextUser,
            );

            // Process artifact junctions (if any) — but don't return early,
            // because file attachments (ConversationDetailAttachment) are checked
            // separately below and may exist even when there are no artifact junctions.
            const seenVersionIds = new Set<string>();
            const uniqueJunctions = (junctions.Success && junctions.Results.length > 0)
                ? junctions.Results.filter((j) => {
                    const vid = j.ArtifactVersionID?.toLowerCase();
                    if (!vid || seenVersionIds.has(vid)) return false;
                    seenVersionIds.add(vid);
                    return true;
                })
                : [];

            const inputArtifacts: InputArtifact[] = [];

            if (uniqueJunctions.length > 0) {
                const versionIds = uniqueJunctions.map((j) => j.ArtifactVersionID);

                const rq = effectiveProvider instanceof DatabaseProviderBase ? new RunQuery(effectiveProvider) : new RunQuery();
                const versionResult = await rq.RunQuery(
                    {
                        QueryName: 'GetArtifactVersionsByID',
                        CategoryPath: '/MJ/AI/Agents/',
                        Parameters: { versionIds },
                    },
                    contextUser,
                );

                const rawRows: ArtifactVersionRow[] =
                    versionResult.Success && Array.isArray(versionResult.Results)
                        ? [...(versionResult.Results as ArtifactVersionRow[])]
                        : [];
                if (!versionResult.Success) {
                    LogError(`[AgentRunner] GetArtifactVersionsByID failed: ${versionResult.ErrorMessage}`);
                }

                // S12 / R2 companion: if GetArtifactVersionsByID failed OR excluded delegate-authorized
                // artifacts, fall back to RunView('MJ: Artifact Versions', contextUser) so delegate ACLs run cleanly.
                const hydrateArtifactVersionsViaRunView = async (targetVersionIds: string[]): Promise<ArtifactVersionRow[]> => {
                    const hydrated: ArtifactVersionRow[] = [];
                    if (!effectiveProvider || targetVersionIds.length === 0) {
                        return hydrated;
                    }
                    const rvMissing = RunView.FromMetadataProvider(effectiveProvider);
                    const inMissing = targetVersionIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
                    const missingRes = await rvMissing.RunView<{
                        ID: string;
                        ArtifactID: string;
                        VersionNumber: number;
                        Name: string | null;
                        Description: string | null;
                        ContentMode: 'File' | 'Text' | null;
                        FileID: string | null;
                        Content: string | null;
                        MimeType: string | null;
                        ForceToolsOnly: boolean | null;
                    }>(
                        {
                            EntityName: 'MJ: Artifact Versions',
                            ExtraFilter: `ID IN (${inMissing})`,
                            Fields: ['ID', 'ArtifactID', 'VersionNumber', 'Name', 'Description', 'ContentMode', 'FileID', 'Content', 'MimeType', 'ForceToolsOnly'],
                            MaxRows: targetVersionIds.length,
                            SkipTotalRowCount: true,
                            ResultType: 'simple',
                        },
                        contextUser,
                    );
                    if (missingRes.Success && missingRes.Results?.length) {
                        const missingArtIds = Array.from(new Set(missingRes.Results.map((v) => v.ArtifactID).filter(Boolean)));
                        const artMap = new Map<string, { Name: string; Description: string | null; TypeID: string }>();
                        if (missingArtIds.length > 0) {
                            const artRes = await rvMissing.RunView<{ ID: string; Name: string; Description: string | null; TypeID: string }>(
                                {
                                    EntityName: 'MJ: Artifacts',
                                    ExtraFilter: `ID IN (${missingArtIds.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
                                    Fields: ['ID', 'Name', 'Description', 'TypeID'],
                                    MaxRows: missingArtIds.length,
                                    SkipTotalRowCount: true,
                                    ResultType: 'simple',
                                },
                                contextUser,
                            );
                            if (artRes.Success && artRes.Results) {
                                for (const a of artRes.Results) {
                                    artMap.set(NormalizeUUID(a.ID), a);
                                }
                            }
                        }
                        await ArtifactMetadataEngine.Instance.Config(false, contextUser, effectiveProvider);
                        const artifactTypesById = IndexByUUID(ArtifactMetadataEngine.Instance.ArtifactTypes, (t) => t.ID);
                        for (const vr of missingRes.Results) {
                            const art = artMap.get(NormalizeUUID(vr.ArtifactID));
                            const artType = art?.TypeID
                                ? artifactTypesById.Get(art.TypeID)
                                : undefined;
                            hydrated.push({
                                VersionID: vr.ID,
                                ArtifactID: vr.ArtifactID,
                                VersionNumber: vr.VersionNumber,
                                VersionName: vr.Name,
                                VersionDescription: vr.Description,
                                ContentMode: vr.ContentMode === 'File' ? 'File' : 'Text',
                                FileID: vr.FileID,
                                Content: vr.Content,
                                MimeType: vr.MimeType,
                                ForceToolsOnly: vr.ForceToolsOnly,
                                ArtifactName: art?.Name ?? 'Artifact',
                                ArtifactDescription: art?.Description ?? null,
                                TypeName: artType?.Name ?? '',
                                ToolLibraryClass: artType?.ToolLibraryClass ?? null,
                                DefaultDeliveryMode: artType?.DefaultDeliveryMode === 'ToolsOnly' ? 'ToolsOnly' : artType?.DefaultDeliveryMode === 'Inline' ? 'Inline' : null,
                            });
                        }
                    } else if (!missingRes.Success) {
                        LogError(`[AgentRunner] Fallback RunView('MJ: Artifact Versions') failed: ${missingRes.ErrorMessage}`);
                    }
                    return hydrated;
                };

                if (effectiveProvider) {
                    const returnedIds = new Set(rawRows.map((r) => NormalizeUUID(r.VersionID)));
                    const missingIds = versionIds.filter((id) => !returnedIds.has(NormalizeUUID(id)));
                    if (missingIds.length > 0) {
                        try {
                            const fallbackRows = await hydrateArtifactVersionsViaRunView(missingIds);
                            rawRows.push(...fallbackRows);
                        } catch (fallbackErr) {
                            LogError(
                                `[AgentRunner] Fallback artifact version hydration failed: ${
                                    fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr)
                                }`,
                            );
                        }
                    }
                }
                if (rawRows.length > 0) {
                    // Deduplicate by normalized ArtifactID keeping the highest VersionNumber so multiple
                    // conversation messages referencing earlier and newer versions collapse onto the latest one.
                    const latestByArtifactId = new Map<string, ArtifactVersionRow>();
                    for (const row of rawRows) {
                        const artId = (row.ArtifactID ?? '').trim();
                        if (!artId) {
                            continue;
                        }
                        const normArtId = NormalizeUUID(artId);
                        const existing = latestByArtifactId.get(normArtId);
                        if (!existing || (row.VersionNumber ?? 0) >= (existing.VersionNumber ?? 0)) {
                            latestByArtifactId.set(normArtId, row);
                        }
                    }

                    const rows = Array.from(latestByArtifactId.values());
                    const canReadByArtifactId = new Map<string, boolean>();
                    const permissionProvider = effectiveProvider;

                    for (const row of rows) {
                        const artId = (row.ArtifactID ?? '').trim();
                        if (!artId) {
                            continue;
                        }
                        const normArtId = NormalizeUUID(artId);
                        if (!canReadByArtifactId.has(normArtId)) {
                            if (!permissionProvider) {
                                canReadByArtifactId.set(normArtId, false);
                                continue;
                            }
                            const perms = await ArtifactPermissionEngine.Instance.ResolvePermissions(
                                permissionProvider,
                                artId,
                                contextUser
                            );
                            canReadByArtifactId.set(normArtId, perms.CanRead === true);
                        }
                    }

                    // P0-17: Resolve the latest MJ: Artifact Versions row per readable ArtifactID
                    // so agents always hydrate from the current head version rather than a stale
                    // version pinned when an earlier conversation message was written.
                    if (effectiveProvider) {
                        const readableRows = rows.filter((r) => {
                            const aid = (r.ArtifactID ?? '').trim();
                            return aid && canReadByArtifactId.get(NormalizeUUID(aid)) === true;
                        });
                        if (readableRows.length > 0) {
                            try {
                                const rv = RunView.FromMetadataProvider(effectiveProvider);
                                const inList = Array.from(new Set(readableRows.map((r) => r.ArtifactID.trim())))
                                    .map((id) => `'${EscapeSQLString(id)}'`)
                                    .join(',');
                                const latestVerRes = await rv.RunView<{
                                    ID: string;
                                    ArtifactID: string;
                                    VersionNumber?: number | null;
                                }>(
                                    {
                                        EntityName: 'MJ: Artifact Versions',
                                        ExtraFilter: `ArtifactID IN (${inList})`,
                                        OrderBy: 'VersionNumber DESC',
                                        Fields: ['ID', 'ArtifactID', 'VersionNumber'],
                                        MaxRows: readableRows.length * 10,
                                        SkipTotalRowCount: true,
                                        ResultType: 'simple',
                                    },
                                    contextUser,
                                );
                                if (latestVerRes.Success && latestVerRes.Results?.length) {
                                    const newerVersionIds: string[] = [];
                                    const seenLatestByArt = new Map<string, { ID: string; VersionNumber: number }>();
                                    for (const vr of latestVerRes.Results) {
                                        const vrArtId = (vr.ArtifactID ?? '').trim();
                                        const vrVerId = (vr.ID ?? '').trim();
                                        if (!vrArtId || !vrVerId) continue;
                                        const normArt = NormalizeUUID(vrArtId);
                                        const vNum = vr.VersionNumber ?? 0;
                                        const prev = seenLatestByArt.get(normArt);
                                        if (!prev || vNum > prev.VersionNumber) {
                                            seenLatestByArt.set(normArt, { ID: vrVerId, VersionNumber: vNum });
                                        }
                                    }
                                    for (const [normArt, latestDb] of seenLatestByArt.entries()) {
                                        const currentRow = latestByArtifactId.get(normArt);
                                        if (
                                            currentRow &&
                                            latestDb.VersionNumber > (currentRow.VersionNumber ?? 0) &&
                                            !UUIDsEqual(latestDb.ID, currentRow.VersionID)
                                        ) {
                                            newerVersionIds.push(latestDb.ID);
                                        }
                                    }
                                    if (newerVersionIds.length > 0) {
                                        const refreshedRes = await rq.RunQuery(
                                            {
                                                QueryName: 'GetArtifactVersionsByID',
                                                CategoryPath: '/MJ/AI/Agents/',
                                                Parameters: { versionIds: newerVersionIds },
                                            },
                                            contextUser,
                                        );
                                        const refreshedRows: ArtifactVersionRow[] =
                                            refreshedRes.Success && Array.isArray(refreshedRes.Results)
                                                ? [...(refreshedRes.Results as ArtifactVersionRow[])]
                                                : [];
                                        if (!refreshedRes.Success) {
                                            LogError(`[AgentRunner] Refresh GetArtifactVersionsByID failed: ${refreshedRes.ErrorMessage}`);
                                        }
                                        const refreshedIds = new Set(refreshedRows.map((r) => NormalizeUUID(r.VersionID)));
                                        const missingRefreshedIds = newerVersionIds.filter((id) => !refreshedIds.has(NormalizeUUID(id)));
                                        if (missingRefreshedIds.length > 0) {
                                            try {
                                                const fallbackLatestRows = await hydrateArtifactVersionsViaRunView(missingRefreshedIds);
                                                refreshedRows.push(...fallbackLatestRows);
                                            } catch (fallbackLatestErr) {
                                                LogError(
                                                    `[AgentRunner] Fallback latest artifact version hydration failed: ${
                                                        fallbackLatestErr instanceof Error ? fallbackLatestErr.message : String(fallbackLatestErr)
                                                    }`,
                                                );
                                            }
                                        }
                                        for (const freshRow of refreshedRows) {
                                            const freshArtId = (freshRow.ArtifactID ?? '').trim();
                                            if (!freshArtId) continue;
                                            const normFresh = NormalizeUUID(freshArtId);
                                            const prior = latestByArtifactId.get(normFresh);
                                            if (!prior || (freshRow.VersionNumber ?? 0) > (prior.VersionNumber ?? 0)) {
                                                latestByArtifactId.set(normFresh, freshRow);
                                            }
                                        }
                                    }
                                }
                            } catch (latestErr) {
                                LogError(
                                    `[AgentRunner] Failed resolving latest artifact versions: ${
                                        latestErr instanceof Error ? latestErr.message : String(latestErr)
                                    }`,
                                );
                            }
                        }
                    }

                    const effectiveRows = Array.from(latestByArtifactId.values());
                    const liveReader = GetArtifactLiveContentReaderHook();

                    for (const row of effectiveRows) {
                        const rowArtifactId = (row.ArtifactID ?? '').trim();
                        if (!rowArtifactId || canReadByArtifactId.get(NormalizeUUID(rowArtifactId)) !== true) {
                            continue;
                        }
                        const artifactName = row.VersionName || row.ArtifactName || 'Untitled';
                        const typeName = row.TypeName || 'Text';

                        let effectiveVersionId = row.VersionID;
                        let effectiveVersionNumber = row.VersionNumber;
                        let content: string | Buffer = '';
                        let liveHydrated = false;

                        if (liveReader) {
                            try {
                                const liveSnap = await liveReader(rowArtifactId, contextUser);
                                if (liveSnap && typeof liveSnap.Content === 'string') {
                                    content = liveSnap.Content;
                                    liveHydrated = true;
                                    if (typeof liveSnap.VersionNumber === 'number') {
                                        effectiveVersionNumber = liveSnap.VersionNumber;
                                    }
                                    if (liveSnap.VersionID) {
                                        effectiveVersionId = liveSnap.VersionID;
                                    }
                                }
                            } catch (liveErr) {
                                LogError(`[AgentRunner] Live content reader failed for artifact ${rowArtifactId}: ${liveErr instanceof Error ? liveErr.message : String(liveErr)}`);
                            }
                        }

                        if (!liveHydrated) {
                            if (row.ContentMode === 'File' && row.FileID) {
                                const downloaded = await this.DownloadArtifactFileContent(row.FileID, contextUser, effectiveProvider);
                                if (downloaded) {
                                    content = downloaded;
                                } else {
                                    LogError(`[AgentRunner] Failed to download file content for artifact "${artifactName}" (FileID: ${row.FileID})`);
                                    continue;
                                }
                            } else {
                                content = row.Content ?? '';
                            }
                        }

                        // Binary artifacts stored as a base64 data URL by the
                        // server hook (xlsx, docx, pdf, image when inline) need
                        // to reach their tool libraries as a Buffer of the
                        // decoded bytes — the libraries call
                        // `Buffer.from(content, 'base64')` and that fails on
                        // the `data:<mime>;base64,` prefix. Pure helper shared
                        // with the server-hook unit tests.
                        if (typeof content === 'string') {
                            content = ExtractBase64FromDataUrl(content);
                        }

                        if (typeof content === 'string' && content) {
                            content = await this.hydrateSqlBackedContent(content, contextUser);
                        }

                        if (typeof content === 'string' || content.length > 0) {
                            const rawDescription = row.VersionDescription || row.ArtifactDescription;
                            const cleanDescription = rawDescription && !rawDescription.startsWith('Payload returned by ')
                                ? rawDescription
                                : undefined;
                            inputArtifacts.push({
                                name: artifactName,
                                typeName,
                                content,
                                ...(row.ArtifactID ? { artifactId: row.ArtifactID } : {}),
                                ...(effectiveVersionId ? { versionId: effectiveVersionId } : {}),
                                ...(effectiveVersionNumber != null ? { versionNumber: effectiveVersionNumber } : {}),
                                ...(cleanDescription ? { description: cleanDescription } : {}),
                                mimeType: row.MimeType ?? undefined,
                                ...(row.ToolLibraryClass ? { toolLibraryClass: row.ToolLibraryClass } : {}),
                                deliveryMode: row.DefaultDeliveryMode ?? 'ToolsOnly',
                                forceToolsOnly: row.ForceToolsOnly === true,
                            });
                        }
                    }
                }
            }

            if (inputArtifacts.length > 0) {
                LogStatus(`[AgentRunner] Gathered ${inputArtifacts.length} input artifact(s) for conversation ${conversationId}: ${inputArtifacts.map(a => `${a.typeName}:"${a.name}" (${a.mimeType || 'no mime'})`).join(', ')}`);
            } else {
                LogStatus(`[AgentRunner] No input artifacts found for conversation ${conversationId} (${junctions.Results.length} artifact junction(s) checked)`);
            }

            return inputArtifacts;
        } catch (error) {
            LogError(`[AgentRunner] Failed to gather conversation artifacts: ${error}`);
            return [];
        }
    }

    /**
     * Data artifacts from some agents persist the SQL spec (columns +
     * `metadata.sql`) but not the resulting rows — the rows are re-executed
     * live by `data-artifact-viewer` at render time. When an agent consumes the
     * artifact directly there is no render step, so the tool library would see
     * an empty `rows` array and report zero data.
     *
     * This method detects that shape (both the single-table legacy format and
     * the multi-table `tables[]` format) and executes the stored SQL via
     * `RunQuery` to inject real rows into the content before it reaches
     * `ArtifactToolManager`. No-op for binary content, non-JSON content, or
     * content that already has rows populated.
     *
     * Security: the stored SQL runs as ad-hoc SQL for `contextUser`, so the provider
     * allows only a single read statement over entity views that user may read in
     * full (no row-level filter, no denied field). It runs on the host's read-only
     * database login when one is configured, and on the default provider otherwise.
     */
    private async hydrateSqlBackedContent(content: string, contextUser: UserInfo): Promise<string> {
        let parsed: SqlBackedPayloadShape;
        try {
            const raw = JSON.parse(content) as AgentRunnerJsonValue;
            if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
                return content;
            }
            parsed = raw as SqlBackedPayloadShape;
        } catch {
            return content;
        }
        if (!this.hasUnhydratedSql(parsed)) {
            return content;
        }

        let changed = false;
        const rq = await this.adhocSqlRunner();

        const rootMeta = parsed.metadata;
        const rootRows = parsed.rows;
        if (rootMeta?.sql && (!rootRows || rootRows.length === 0)) {
            const result = await rq.RunQuery({ SQL: rootMeta.sql }, contextUser);
            if (result.Success) {
                parsed.rows = result.Results as AgentRunnerJsonObject[];
                parsed.metadata = {
                    ...rootMeta,
                    rowCount: result.RowCount,
                    executionTimeMs: result.ExecutionTime,
                };
                changed = true;
            } else {
                LogError(`[AgentRunner] hydrateSqlBackedContent root SQL failed: ${result.ErrorMessage}`);
            }
        }

        const tables = parsed.tables;
        if (Array.isArray(tables)) {
            for (const table of tables) {
                if (table?.metadata?.sql && (!table.rows || table.rows.length === 0)) {
                    const result = await rq.RunQuery({ SQL: table.metadata.sql }, contextUser);
                    if (result.Success) {
                        table.rows = result.Results as AgentRunnerJsonObject[];
                        table.metadata.rowCount = result.RowCount;
                        table.metadata.executionTimeMs = result.ExecutionTime;
                        changed = true;
                    } else {
                        LogError(`[AgentRunner] hydrateSqlBackedContent table SQL failed: ${result.ErrorMessage}`);
                    }
                }
            }
        }

        return changed ? JSON.stringify(parsed) : content;
    }

    /** True when the parsed artifact carries stored SQL whose rows are missing. */
    private hasUnhydratedSql(parsed: SqlBackedPayloadShape): boolean {
        const rootMeta = parsed.metadata;
        const rootRows = parsed.rows;
        if (rootMeta?.sql && (!rootRows || rootRows.length === 0)) {
            return true;
        }
        const tables = parsed.tables;
        return Array.isArray(tables) && tables.some(t => !!t?.metadata?.sql && (!t.rows || t.rows.length === 0));
    }

    /**
     * A RunQuery on the host's read-only database login when one is registered with the action
     * engine, otherwise on the default provider.
     */
    private async adhocSqlRunner(): Promise<RunQuery> {
        try {
            const readOnly = await ActionEngineServer.Instance.GetReadOnlyProvider();
            if (readOnly) {
                return new RunQuery(readOnly);
            }
        } catch (error) {
            LogError(`[AgentRunner] Could not open the read-only provider; using the default provider: ${error instanceof Error ? error.message : String(error)}`);
        }
        return new RunQuery();
    }

    /**
     * Infer an artifact type name from a MIME type so ArtifactToolManager
     * can resolve the correct tool library.
     */
    private inferArtifactTypeName(mimeType: string): string {
        if (mimeType.startsWith('application/pdf')) return 'PDF';
        if (mimeType.includes('spreadsheet') || mimeType.includes('excel') || mimeType.includes('ms-excel')) return 'Excel';
        if (mimeType.includes('wordprocessing') || mimeType.includes('msword')) return 'Word';
        if (mimeType === 'application/json') return 'JSON';
        if (mimeType.startsWith('text/')) return 'Text';
        return 'Text'; // Fallback
    }

    /**
     * Downloads binary content for a file-backed artifact from MJStorage.
     * Reads the `MJ: Files` row as the user, then resolves it through
     * `FileStorageEngine.ResolveFileObject`, which applies the storage-account gate and the
     * tracked-file rule before any driver call — the same path every other file-ID route uses.
     *
     * @param fileId - The MJ: Files entity ID referenced by ArtifactVersion.FileID
     * @param contextUser - User context for storage driver authentication
     * @returns Buffer of file content, or null if download fails
     */
    protected async DownloadArtifactFileContent(fileId: string, contextUser: UserInfo, provider?: IMetadataProvider): Promise<Buffer | null> {
        if (!IsValidUUID(fileId)) {
            LogError(`[AgentRunner] Refusing to read artifact file content: '${fileId}' is not a file ID`);
            return null;
        }
        try {
            const md = provider ?? this._provider;
            await FileStorageEngine.Instance.Config(false, contextUser, md);

            const rv = RunView.FromMetadataProvider(md);
            const fileResult = await rv.RunView<{ ID: string; Name: string; ContentType: string; ProviderID: string; ProviderKey: string }>(
                {
                    EntityName: 'MJ: Files',
                    ExtraFilter: `ID = '${EscapeSQLString(fileId.trim())}'`,
                    Fields: ['ID', 'Name', 'ContentType', 'ProviderID', 'ProviderKey'],
                    ResultType: 'simple',
                },
                contextUser,
            );

            if (!fileResult.Success || fileResult.Results.length === 0) {
                LogError(`[AgentRunner] File not found in MJ: Files for FileID: ${fileId}`);
                return null;
            }

            // Account gate and tracked-file rule first; a refusal throws and is logged below.
            const resolved = await FileStorageEngine.Instance.ResolveFileObject(fileResult.Results[0], contextUser, 'Read', md);
            if (!resolved) {
                LogError(`[AgentRunner] No FileStorageAccount found for ProviderID: ${fileResult.Results[0].ProviderID}`);
                return null;
            }
            const content = await resolved.Driver.GetObject({ fullPath: resolved.ObjectKey });

            // GetObject returns string or Buffer depending on provider
            if (Buffer.isBuffer(content)) {
                return content;
            }
            return Buffer.from(content as string);
        } catch (error) {
            LogError(`[AgentRunner] Failed to download file content for FileID ${fileId}: ${error}`);
            return null;
        }
    }
}