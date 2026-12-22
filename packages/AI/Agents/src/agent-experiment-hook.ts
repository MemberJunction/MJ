/**
 * @fileoverview Root AI canary/experiment interceptor helper extracted from {@link AgentRunner}.
 *
 * Resolves an optional root experiment, applies any variant override onto a shallow clone of
 * `ExecuteAgentParams`, propagates {@link AIExperimentContext} across async child calls, and
 * records exposure/completion telemetry without ever throwing on interceptor failures.
 *
 * @module @memberjunction/ai-agents
 */

import { randomUUID } from 'node:crypto';
import { LogError, type IMetadataProvider } from '@memberjunction/core';
import {
    AI_EXPERIMENT_UNSUPPORTED_OVERRIDE_ERROR_CODE,
    AIExperimentContextManager,
    AIExperimentInterceptorRegistry,
    DetermineExperimentOriginExclusion,
    GetUnsupportedExperimentOverrides,
    SanitizeExperimentErrorCode,
    type AIExperimentContext,
    type AIExperimentExecutionOutcome,
    type AIExperimentExposureResult,
    type AIExperimentOriginExclusionReason,
    type AIExperimentRoutingDecision,
    type ExecuteAgentParams,
    type ExecuteAgentResult,
    type IAIExperimentInterceptor,
} from '@memberjunction/ai-core-plus';
import { AgentAudienceAddsReader } from './agent-audience';

interface PreparedAgentExperimentExecution<C> {
    EffectiveParams: ExecuteAgentParams<C>;
    Enrolled: boolean;
    IsControl: boolean | undefined;
    OriginExcludedReason: AIExperimentOriginExclusionReason | undefined;
}

/**
 * Resolves an optional root AI canary experiment, applies any variant override onto a shallow
 * clone of `runParams`, propagates {@link AIExperimentContext} across async child calls, and
 * records exposure/completion telemetry without ever throwing on interceptor failures.
 */
export async function ExecuteWithAgentExperimentInterceptor<C, R>(
    runParams: ExecuteAgentParams<C>,
    provider: IMetadataProvider | undefined,
    invoke: (effectiveParams: ExecuteAgentParams<C>) => Promise<ExecuteAgentResult<R>>,
): Promise<ExecuteAgentResult<R>> {
    const interceptor = AIExperimentInterceptorRegistry.Instance.Interceptor;
    const baseParams: ExecuteAgentParams<C> = { ...runParams, provider };
    if (!interceptor) {
        return await invoke(baseParams);
    }

    const existingContext = AIExperimentContextManager.Instance.GetContext();
    const exclusion = determineAgentOriginExclusion(runParams, existingContext);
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
                () => invoke(baseParams),
            );
        }
        return await invoke(baseParams);
    }

    const invocationId = randomUUID();
    const rootRunId = randomUUID();
    const isSharedConversation = AgentAudienceAddsReader(runParams.Audience, runParams.contextUser?.ID);
    const decision = await safeResolveExperiment(interceptor, {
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

    const prepared = await prepareAgentExperimentExecution(
        baseParams,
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

    return await runAgentInExperimentContext(
        context,
        interceptor,
        decision,
        invocationId,
        prepared,
        runParams,
        provider,
        invoke,
    );
}

function determineAgentOriginExclusion<C>(
    runParams: ExecuteAgentParams<C>,
    existingContext: AIExperimentContext | undefined,
): AIExperimentOriginExclusionReason | null {
    const isSubAgentExecution =
        Boolean(runParams.parentRun) ||
        (runParams.parentDepth ?? 0) > 0 ||
        (runParams.parentAgentHierarchy?.length ?? 0) > 0;
    const hasExplicitCallerOverride =
        Boolean(runParams.override?.modelId?.trim()) ||
        Boolean(runParams.override?.vendorId?.trim()) ||
        Boolean(runParams.configurationId?.trim()) ||
        runParams.effortLevel !== undefined;
    return DetermineExperimentOriginExclusion({
        HasActiveExperimentContext: existingContext !== undefined,
        TestRunId: runParams.testRunId,
        IsSubAgentExecution: isSubAgentExecution,
        HasExplicitCallerOverride: hasExplicitCallerOverride,
    });
}

async function runAgentInExperimentContext<C, R>(
    context: AIExperimentContext,
    interceptor: IAIExperimentInterceptor,
    decision: AIExperimentRoutingDecision | null,
    invocationId: string,
    prepared: PreparedAgentExperimentExecution<C>,
    runParams: ExecuteAgentParams<C>,
    provider: IMetadataProvider | undefined,
    invoke: (effectiveParams: ExecuteAgentParams<C>) => Promise<ExecuteAgentResult<R>>,
): Promise<ExecuteAgentResult<R>> {
    const startedAtMs = Date.now();
    return await AIExperimentContextManager.Instance.RunInContext(context, async () => {
        try {
            const result = await invoke(prepared.EffectiveParams);
            if (prepared.Enrolled && decision?.SplitTestId && decision.ObservationId) {
                const outcome: AIExperimentExecutionOutcome =
                    result.agentRun?.Status === 'Cancelled'
                        ? 'Cancelled'
                        : result.success
                          ? 'Completed'
                          : 'Failed';
                await safeCompleteExperimentObservation(interceptor, {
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
                    ErrorCode: result.success
                        ? undefined
                        : SanitizeExperimentErrorCode(result.errorMessage ?? result.agentRun?.ErrorMessage),
                });
            }
            return result;
        } catch (error) {
            if (prepared.Enrolled && decision?.SplitTestId && decision.ObservationId) {
                await safeCompleteExperimentObservation(interceptor, {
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

async function prepareAgentExperimentExecution<C>(
    baseParams: ExecuteAgentParams<C>,
    provider: IMetadataProvider | undefined,
    interceptor: IAIExperimentInterceptor,
    decision: AIExperimentRoutingDecision | null,
    invocationId: string,
): Promise<PreparedAgentExperimentExecution<C>> {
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
        await safeCompleteExperimentObservation(interceptor, {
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
        const exposure = await safeConfirmExperimentExposure(interceptor, {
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
        EffectiveParams: applyExperimentOverrideToAgentParams(baseParams, decision),
        Enrolled: true,
        IsControl: decision.IsControl,
        OriginExcludedReason: decision.OriginExcludedReason,
    };
}

function applyExperimentOverrideToAgentParams<C>(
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

async function safeResolveExperiment(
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

async function safeConfirmExperimentExposure(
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

async function safeCompleteExperimentObservation(
    interceptor: IAIExperimentInterceptor,
    event: Parameters<IAIExperimentInterceptor['CompleteObservation']>[0],
): Promise<void> {
    try {
        await interceptor.CompleteObservation(event);
    } catch (err) {
        LogError(`AgentRunner: AI experiment CompleteObservation failed (continuing execution): ${err instanceof Error ? err.message : String(err)}`, undefined, err);
    }
}
