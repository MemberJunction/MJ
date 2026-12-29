/**
 * @fileoverview Default pluggable implementation of {@link BaseAgentStepExecutionHelper}.
 *
 * Encapsulates the iterative execution loop (`ExecuteAgentInternal`), step dispatch
 * (`ExecuteNextStep`), post-prompt step processing (`ProcessNextStep`), Plan Mode
 * approval steps, and delegates step validation / error classification to
 * {@link AgentStepValidationHelper}.
 *
 * @module @memberjunction/ai-agents
 */

import type {
    AgentChatMessage,
    AgentConfiguration,
    AgentPayloadChangeRequest,
    AgentResponseForm,
    AIPromptRunResult,
    BaseAgentNextStep,
    ExecuteAgentParams,
    ExecuteAgentResult,
    MJAIAgentEntityExtended,
    MJAIAgentRunEntityExtended,
    MJAIAgentRunStepEntityExtended,
} from '@memberjunction/ai-core-plus';
import type { MJAIAgentEntity, MJAIAgentTypeEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { ActiveRunGovernanceRegistry } from '../../ActiveRunGovernanceRegistry';
import { COMPLETE_TASK_TOOL } from '../../native-tools/control-tools';
import { BuildToolResultTurn, type NativeToolResult } from '../../native-tools/tool-result-turns';
import { IsPromptTurnStep, RepeatedFailingStepTracker } from '../../repeated-failing-step';
import { DEFAULT_AGENT_HELPER_KEY, SafeResolveEffectiveAgentProperties } from '../AgentHelperResolver';
import type { AgentRunContext } from '../AgentRunContext';
import { AgentPayloadHelper } from '../payload/AgentPayloadHelper';
import { AnswerNativeStepToolCall } from '../actions/NativeStepToolAnswer';
import { AgentStepTypeRegistry } from './AgentStepTypeRegistry';
import { AgentStepValidationHelper } from './AgentStepValidationHelper';
import { BaseAgentStepExecutionHelper } from './BaseAgentStepExecutionHelper';

/**
 * Default pluggable step-execution helper registered under `'Default'`.
 */
@RegisterClass(BaseAgentStepExecutionHelper, DEFAULT_AGENT_HELPER_KEY)
export class AgentStepExecutionHelper extends BaseAgentStepExecutionHelper {
    /** Bound consecutive empty-output or missing-nextStep loop turns so the agent aborts cleanly instead of spinning into ProgressStalled. */
    private static readonly MAX_CONSECUTIVE_EMPTY_OR_MISSING_LOOP_OUTPUTS = 2;

    private readonly _validation = new AgentStepValidationHelper();

    public override async ExecuteAgentInternal<P = unknown, C = P>(
        ctx: AgentRunContext,
        params: ExecuteAgentParams<C>,
        config: AgentConfiguration
    ): Promise<{ finalStep: BaseAgentNextStep<P>; stepCount: number }> {
        // If a wrapper subclass overrode `executeAgentInternal` and delegated to `super.executeAgentInternal`,
        // immediately resume the sliding inactivity watchdog so the standard BaseAgent loop stays
        // supervised (while custom non-delegating loops remain suspended until their finally block).
        ctx.LivenessWatchdog?.ResumeFromExternalWait('custom-execute-agent-internal');
        let continueExecution = true;
        let currentNextStep: BaseAgentNextStep<P> | null =
            (ctx.ResumedCheckpointContext?.RestoredNextStep as BaseAgentNextStep<P> | null) ?? null;
        ctx.PendingLoopCursorToResume = ctx.ResumedCheckpointContext?.RestoredLoopCursor ?? null;
        if (ctx.ResumedCheckpointContext) {
            ctx.ResumedCheckpointContext.RestoredNextStep = null;
        }
        let stepCount = ctx.ResumedCheckpointContext?.StartingStepCount ?? 0;
        let consecutiveFailedSteps = 0;
        let consecutiveUnproductiveRetries = 0;
        let consecutiveEmptyOrMissingLoopOutputs = 0;
        let previousTokensTotal = ctx.Hooks.CalculateTokenStats().TotalTokens;
        const repeatedFailures =
            ctx.AgentTypeInstance?.UsesActionCircuitBreaker === false ? null : new RepeatedFailingStepTracker();

        while (continueExecution) {
            if (params.cancellationToken?.aborted) {
                throw new Error('Cancelled during execution');
            }
            if (
                ctx.PendingCheckpointPersistence ||
                ctx.PausedRunOutcome ||
                ActiveRunGovernanceRegistry.Instance.IsPausePersistencePending(ctx.AgentRun?.ID, ctx.ActiveProvider)
            ) {
                continueExecution = false;
                break;
            }

            const preStepPayload = (currentNextStep?.newPayload ?? currentNextStep?.previousPayload ?? params.payload) as P;
            const allowRemotePausePoll = stepCount > 0 || ctx.PromptTurnCount > 0 || Boolean(ctx.ResumedCheckpointContext);
            const preCoopPaused = await ctx.Hooks.CheckAndPauseOnCooperativeRequest(
                params,
                preStepPayload,
                currentNextStep,
                undefined,
                allowRemotePausePoll
            );
            if (preCoopPaused) {
                return {
                    finalStep: {
                        step: 'Success',
                        terminate: true,
                        previousPayload: preStepPayload,
                        newPayload: preStepPayload,
                        message: preCoopPaused.PauseResult.Checkpoint.Summary,
                    },
                    stepCount,
                };
            }
            const preStepPaused = await ctx.Hooks.CheckAndPauseOnBudgetBreach(params, preStepPayload, currentNextStep);
            if (preStepPaused) {
                return {
                    finalStep: {
                        step: 'Success',
                        terminate: true,
                        previousPayload: preStepPayload,
                        newPayload: preStepPayload,
                        message: preStepPaused.PauseResult.Checkpoint.Summary,
                    },
                    stepCount,
                };
            }

            if (params.messageExpirationOverride || ctx.Hooks.IsMidLoopCompactionThresholdReached(params)) {
                await ctx.Hooks.PruneAndCompactExpiredMessages(params, ctx.PromptTurnCount);
            }

            ctx.Hooks.LogStatus(`🔄 Executing step ${stepCount + 1} for agent '${params.agent.Name}'`, true, params);
            const prevCompletedTasksCount = ctx.ScratchpadManager.GetTaskCounts().completed;
            const prevConsultRoundsTotal = ctx.Hooks.GetTotalSubAgentConsultRounds();
            const executedDecision = currentNextStep;
            const nextStep = await ctx.Hooks.ExecuteNextStep<P>(params, config, currentNextStep, stepCount);
            stepCount++;
            ctx.LivenessWatchdog?.RecordProgress({ Kind: 'step-complete', Detail: nextStep.step });

            if (nextStep.step === 'Failed' && params.cancellationToken?.aborted) {
                throw new Error('Cancelled during execution');
            }

            if (nextStep.promoteMediaOutputs && nextStep.promoteMediaOutputs.length > 0) {
                ctx.Hooks.PromoteMediaOutputs(nextStep.promoteMediaOutputs);
            }

            if (nextStep.step === 'Failed' && !nextStep.terminate) {
                consecutiveFailedSteps++;
                const maxConsecutiveFailed = ctx.MaxConsecutiveFailedSteps;
                if (consecutiveFailedSteps >= maxConsecutiveFailed) {
                    ctx.Hooks.LogError(
                        `⛔ Agent '${params.agent.Name}' reached maximum consecutive failed steps ` +
                            `(${maxConsecutiveFailed}). Forcing termination to prevent infinite loop.`,
                        {
                            agent: params.agent,
                            category: 'ExecutionSafetyNet',
                            metadata: {
                                consecutiveFailures: consecutiveFailedSteps,
                                lastError: nextStep.errorMessage,
                            },
                        }
                    );
                    nextStep.terminate = true;
                    nextStep.errorMessage =
                        `Agent terminated after ${consecutiveFailedSteps} consecutive failed steps. ` +
                        `Last error: ${nextStep.errorMessage || 'Unknown'}`;
                }
            } else if (nextStep.step !== 'Failed') {
                consecutiveFailedSteps = 0;
            }

            if (repeatedFailures && executedDecision && !IsPromptTurnStep(executedDecision) && !nextStep.terminate) {
                ctx.Hooks.CheckRepeatedFailingStep(params, repeatedFailures, executedDecision, nextStep);
            }

            const isUnproductiveRetry = nextStep.step === 'Retry' && !nextStep.terminate && !!nextStep.errorMessage;
            if (isUnproductiveRetry) {
                consecutiveUnproductiveRetries++;
                const maxUnproductiveRetries = ctx.MaxConsecutiveUnproductiveRetries;
                if (consecutiveUnproductiveRetries >= maxUnproductiveRetries) {
                    ctx.Hooks.LogError(
                        `⛔ Agent '${params.agent.Name}' reached maximum consecutive unproductive retries ` +
                            `(${maxUnproductiveRetries}). The model is repeatedly returning output ` +
                            `that cannot be parsed or validated. Forcing termination to prevent infinite loop.`,
                        {
                            agent: params.agent,
                            category: 'ExecutionSafetyNet',
                            metadata: {
                                consecutiveUnproductiveRetries,
                                lastError: nextStep.errorMessage,
                            },
                        }
                    );
                    nextStep.step = 'Failed';
                    nextStep.terminate = true;
                    nextStep.errorMessage =
                        `Agent terminated after ${consecutiveUnproductiveRetries} consecutive unproductive retries ` +
                        `(model repeatedly returned output that could not be parsed or validated). ` +
                        `Last error: ${nextStep.errorMessage || 'Unknown'}`;
                }
            } else {
                consecutiveUnproductiveRetries = 0;
            }

            if (this.isEmptyOrMissingNextStepLoopFailure(nextStep)) {
                consecutiveEmptyOrMissingLoopOutputs++;
                const emptyLoopCap = Math.min(
                    AgentStepExecutionHelper.MAX_CONSECUTIVE_EMPTY_OR_MISSING_LOOP_OUTPUTS,
                    nextStep.step === 'Failed' ? ctx.MaxConsecutiveFailedSteps : ctx.MaxConsecutiveUnproductiveRetries
                );
                if (consecutiveEmptyOrMissingLoopOutputs >= emptyLoopCap) {
                    ctx.Hooks.LogError(
                        `⛔ Agent '${params.agent.Name}' reached maximum consecutive empty or missing-nextStep loop outputs ` +
                            `(${emptyLoopCap}). Forcing termination to avoid spinning into a stall.`,
                        {
                            agent: params.agent,
                            category: 'ExecutionSafetyNet',
                            metadata: {
                                consecutiveEmptyOrMissingLoopOutputs,
                                lastError: nextStep.errorMessage,
                            },
                        }
                    );
                    nextStep.step = 'Failed';
                    nextStep.terminate = true;
                    nextStep.errorMessage =
                        `Agent terminated after ${consecutiveEmptyOrMissingLoopOutputs} consecutive empty or incomplete loop responses. ` +
                        `Last error: ${nextStep.errorMessage || 'No output received from model'}`;
                }
            } else {
                consecutiveEmptyOrMissingLoopOutputs = 0;
            }

            if (ctx.PausedRunOutcome) {
                const pausePayload = (nextStep.newPayload ?? nextStep.previousPayload ?? params.payload) as P;
                return {
                    finalStep: {
                        step: 'Success',
                        terminate: true,
                        previousPayload: pausePayload,
                        newPayload: pausePayload,
                        message: ctx.PausedRunOutcome.PauseResult.Checkpoint.Summary,
                    },
                    stepCount,
                };
            }
            if (nextStep.terminate) {
                continueExecution = false;
                ctx.Hooks.SkipHeldDecisions(params, 'the run ended after the step that carried them');
                ctx.Hooks.LogStatus(
                    `🏁 Agent '${params.agent.Name}' terminating after ${stepCount} steps with result: ${nextStep.step}`,
                    true,
                    params
                );
            } else {
                const tokenStatsNow = ctx.Hooks.CalculateTokenStats();
                const tokensDelta = Math.max(0, tokenStatsNow.TotalTokens - previousTokensTotal);
                previousTokensTotal = tokenStatsNow.TotalTokens;

                const postCoopPayload = (nextStep.newPayload ?? nextStep.previousPayload ?? params.payload) as P;
                const postCoopPaused = await ctx.Hooks.CheckAndPauseOnCooperativeRequest(
                    params,
                    postCoopPayload,
                    nextStep
                );
                if (postCoopPaused) {
                    return {
                        finalStep: {
                            step: 'Success',
                            terminate: true,
                            previousPayload: postCoopPayload,
                            newPayload: postCoopPayload,
                            message: postCoopPaused.PauseResult.Checkpoint.Summary,
                        },
                        stepCount,
                    };
                }

                const isPromptFailureOrParseRetry =
                    isUnproductiveRetry || (nextStep.step === 'Failed' && !nextStep.terminate && consecutiveFailedSteps > 0);
                const isConsultContinuation = ctx.Hooks.GetTotalSubAgentConsultRounds() > prevConsultRoundsTotal;
                const postStepPaused = await ctx.Hooks.EvaluateRunawayGovernanceAfterStep(
                    params,
                    nextStep,
                    stepCount,
                    prevCompletedTasksCount,
                    tokensDelta,
                    isPromptFailureOrParseRetry,
                    isConsultContinuation
                );
                if (postStepPaused) {
                    const pausePayload = (nextStep.newPayload ?? nextStep.previousPayload ?? params.payload) as P;
                    return {
                        finalStep: {
                            step: 'Success',
                            terminate: true,
                            previousPayload: pausePayload,
                            newPayload: pausePayload,
                            message: postStepPaused.PauseResult.Checkpoint.Summary,
                        },
                        stepCount,
                    };
                }

                currentNextStep = nextStep;
                if (!currentNextStep.newPayload && currentNextStep.previousPayload) {
                    currentNextStep.newPayload = currentNextStep.previousPayload;
                }
                ctx.Hooks.LogStatus(
                    `➡️ Agent '${params.agent.Name}' continuing to next step: ${nextStep.step}`,
                    true,
                    params
                );
            }

            currentNextStep = nextStep;
            if (!currentNextStep.newPayload && currentNextStep.previousPayload) {
                currentNextStep.newPayload = currentNextStep.previousPayload;
            }
        }

        return { finalStep: currentNextStep!, stepCount };
    }

    public override async ExecuteNextStep<P = unknown>(
        ctx: AgentRunContext,
        params: ExecuteAgentParams,
        config: AgentConfiguration,
        previousDecision: BaseAgentNextStep<P> | null,
        stepCount: number = 0
    ): Promise<BaseAgentNextStep<P>> {
        const currentPayload = (previousDecision?.newPayload ?? previousDecision?.previousPayload ?? params.payload) as P;
        const decisionPolicy = previousDecision
            ? AgentStepTypeRegistry.Instance.ResolveEffectivePolicy(previousDecision.step)
            : null;
        const countsAgainstTreeBudget = previousDecision
            ? (decisionPolicy ? decisionPolicy.CountsAgainstTreeBudget : previousDecision.step !== 'Chat')
            : true;
        if (countsAgainstTreeBudget && previousDecision?.terminate !== true) {
            const treeBudgetResult = ctx.Hooks.CheckTreeBudgetLimit(params);
            if (treeBudgetResult.exceeded) {
                ctx.Hooks.LogStatus(`⛔ Execution guardrail exceeded: ${treeBudgetResult.reason}`, false, params);
                return {
                    ...(previousDecision ?? {}),
                    step: 'Failed',
                    terminate: true,
                    previousPayload: currentPayload,
                    newPayload: currentPayload,
                    message: treeBudgetResult.reason,
                    errorMessage: treeBudgetResult.reason,
                };
            }
        }

        if (!previousDecision) {
            const initialStep = await ctx.AgentTypeInstance!.DetermineInitialStep<P>(
                params,
                params.payload,
                ctx.AgentTypeState
            );
            if (initialStep?.step !== 'Failed') {
                await this.RecordExecutionRouting(ctx, params);
            }

            if (initialStep) {
                return initialStep;
            }

            return await ctx.Hooks.ExecutePromptStep<P>(params, config, undefined, stepCount);
        }

        const customNextStep = await ctx.AgentTypeInstance!.PreProcessNextStep(
            params,
            previousDecision,
            previousDecision.newPayload || previousDecision.previousPayload,
            ctx.AgentTypeState
        );

        if (customNextStep) {
            return customNextStep as BaseAgentNextStep<P>;
        }

        const execPolicy = decisionPolicy ?? AgentStepTypeRegistry.Instance.ResolveEffectivePolicy(previousDecision.step);
        if (!execPolicy) {
            throw new Error(`Unsupported next step: ${previousDecision.step}`);
        }
        const execAgentTypeName = ctx.AgentConfig?.agentType?.Name ?? null;
        if (!AgentStepTypeRegistry.Instance.DoesStepApplyToAgentType(execPolicy.AppliesTo, execAgentTypeName)) {
            throw new Error(
                `Step type '${execPolicy.StepKey}' does not apply to agent type '${execAgentTypeName}' (AppliesTo='${execPolicy.AppliesTo}')`
            );
        }
        if (execPolicy.ConfigSchema && execPolicy.ConfigSchema.trim().length > 0) {
            const schemaResult = execPolicy.Handler.ValidateConfigSchema(
                execPolicy.ConfigSchema,
                previousDecision.customStepData
            );
            if (!schemaResult.Valid) {
                const errorMessage = `Custom step '${execPolicy.StepKey}' customStepData failed ConfigSchema validation: ${schemaResult.Errors.join('; ')}`;
                ctx.Hooks.LogError(errorMessage, {
                    agent: params.agent,
                    category: 'CustomStepConfigSchemaValidation',
                    metadata: {
                        stepKey: execPolicy.StepKey,
                        validationErrors: schemaResult.Errors,
                    },
                });
                return {
                    ...previousDecision,
                    step: 'Failed',
                    terminate: true,
                    previousPayload: currentPayload,
                    newPayload: currentPayload,
                    message: errorMessage,
                    errorMessage,
                };
            }
        }
        return execPolicy.Handler.Execute<P>(ctx, params, config, previousDecision, stepCount);
    }

    public override async RecordExecutionRouting(ctx: AgentRunContext, params: ExecuteAgentParams): Promise<void> {
        const routing = ctx.AgentTypeInstance!.DescribeExecutionRouting(ctx.AgentTypeState);
        if (!routing) return;

        ctx.Hooks.LogStatus(`🧭 ${routing.StepName}: ${routing.Reason}`, true, params);
        await ctx.Hooks.CreateStepEntity({
            stepType: 'Decision',
            stepName: routing.StepName,
            contextUser: params.contextUser,
            completed: { success: true, outputData: { ...routing.Detail, reason: routing.Reason } },
        });
    }

    public override ValidateNextStep<P>(ctx: AgentRunContext, params: ExecuteAgentParams, nextStep: BaseAgentNextStep<P>, currentPayload: P, agentRun: MJAIAgentRunEntityExtended, currentStep: MJAIAgentRunStepEntityExtended): Promise<BaseAgentNextStep<P>> {
        return this._validation.ValidateNextStep(ctx, params, nextStep, currentPayload, agentRun, currentStep);
    }

    public override ValidatePlanNextStep<P>(ctx: AgentRunContext, params: ExecuteAgentParams, nextStep: BaseAgentNextStep<P>, currentPayload: P, agentRun: MJAIAgentRunEntityExtended, currentStep: MJAIAgentRunStepEntityExtended): Promise<BaseAgentNextStep<P>> {
        return this._validation.ValidatePlanNextStep(ctx, params, nextStep, currentPayload, agentRun, currentStep);
    }

    public override ValidateFailedNextStep<P>(_ctx: AgentRunContext, params: ExecuteAgentParams, nextStep: BaseAgentNextStep<P>, currentPayload: P, agentRun: MJAIAgentRunEntityExtended, currentStep: MJAIAgentRunStepEntityExtended): Promise<BaseAgentNextStep<P>> {
        return this._validation.ValidateFailedNextStep(params, nextStep, currentPayload, agentRun, currentStep);
    }

    public override ValidateRetryNextStep<P>(_ctx: AgentRunContext, params: ExecuteAgentParams, nextStep: BaseAgentNextStep<P>, currentPayload: P, agentRun: MJAIAgentRunEntityExtended, currentStep: MJAIAgentRunStepEntityExtended): Promise<BaseAgentNextStep<P>> {
        return this._validation.ValidateRetryNextStep(params, nextStep, currentPayload, agentRun, currentStep);
    }

    public override ValidateChatNextStep<P>(ctx: AgentRunContext, params: ExecuteAgentParams, nextStep: BaseAgentNextStep<P>, currentPayload: P, agentRun: MJAIAgentRunEntityExtended, currentStep: MJAIAgentRunStepEntityExtended, chatHandlingOption?: MJAIAgentEntity['ChatHandlingOption']): Promise<BaseAgentNextStep<P>> {
        return this._validation.ValidateChatNextStep(ctx, params, nextStep, currentPayload, agentRun, currentStep, chatHandlingOption);
    }

    public override IsFatalPromptError(_ctx: AgentRunContext, promptResult: AIPromptRunResult): boolean {
        return this._validation.IsFatalPromptError(promptResult);
    }

    public override IsConfigurationError(ctx: AgentRunContext, errorMessage: string, config?: AgentConfiguration): { isConfigError: boolean; detailedMessage: string } {
        return this._validation.IsConfigurationError(ctx, errorMessage, config);
    }

    public override async ProcessNextStep<P>(
        ctx: AgentRunContext,
        nextStep: BaseAgentNextStep<P>,
        params: ExecuteAgentParams,
        _agentType: MJAIAgentTypeEntity,
        _promptResult: AIPromptRunResult,
        currentPayload: P,
        currentStep: MJAIAgentRunStepEntityExtended
    ): Promise<BaseAgentNextStep<P>> {
        const heldCompletionChange = AgentPayloadHelper.CarriesCompletionChange(nextStep)
            ? nextStep.payloadChangeRequest
            : undefined;
        let validatedRaw: BaseAgentNextStep<P>;
        try {
            validatedRaw = await ctx.Hooks.ValidateNextStep<P>(params, nextStep, currentPayload, ctx.AgentRun!, currentStep);
        } finally {
            ctx.TurnPayloadChangeApplied = false;
        }
        const validatedNextStep = this.preserveTurnMetadata(nextStep, validatedRaw);

        const rawGuardrailStep = this.preserveTurnMetadata(
            validatedNextStep,
            await ctx.Hooks.CheckExecutionGuardrails<P>(
                params,
                validatedNextStep,
                currentPayload,
                ctx.AgentRun!,
                currentStep
            )
        );
        const guardrailCheckedStep = this.NoteHeldCompletionChange(ctx, heldCompletionChange, rawGuardrailStep);

        ctx.Hooks.LogStatus(
            `📌 Next step determined: ${guardrailCheckedStep.step}${guardrailCheckedStep.terminate ? ' (terminating)' : ''}`,
            true,
            params
        );

        ctx.Hooks.AppendNativeAssistantTurn(params, guardrailCheckedStep);
        ctx.Hooks.AppendAgentToolResults(params, guardrailCheckedStep);

        if (guardrailCheckedStep.step === 'Success') {
            if (guardrailCheckedStep.payloadToolCallId && guardrailCheckedStep.nativeTurn?.sendResultsNatively) {
                const toolName = this.NativeToolNameForCall(ctx, guardrailCheckedStep, guardrailCheckedStep.payloadToolCallId);
                this.answerNativePayloadToolCall(
                    ctx,
                    params,
                    guardrailCheckedStep,
                    toolName === COMPLETE_TASK_TOOL ? 'Task complete.' : 'Payload change applied.',
                    false
                );
            }
        } else if (guardrailCheckedStep.step === 'Retry') {
            const answeredPayload = this.answerRetryPayloadToolCall(ctx, params, guardrailCheckedStep);
            const isDeferredStepRetry = Boolean(
                guardrailCheckedStep.stepToolCall &&
                (guardrailCheckedStep.pipeline || guardrailCheckedStep.messageIndex !== undefined)
            );
            if (!isDeferredStepRetry) {
                const reason =
                    guardrailCheckedStep.retryInstructions ||
                    guardrailCheckedStep.message ||
                    guardrailCheckedStep.errorMessage;
                const answeredRemaining = this.AnswerNativeRetryTurn(
                    ctx,
                    params,
                    guardrailCheckedStep,
                    reason || 'Step validation failed.'
                );
                if (reason && !answeredRemaining && !answeredPayload) {
                    params.conversationMessages.push({
                        role: 'user',
                        content: `Retrying due to: ${reason}`,
                    });
                }
            }
        } else if (guardrailCheckedStep.step === 'Failed') {
            const failReason =
                guardrailCheckedStep.errorMessage || guardrailCheckedStep.message || 'Step validation failed.';
            if (guardrailCheckedStep.payloadToolCallId && guardrailCheckedStep.nativeTurn?.sendResultsNatively) {
                const toolName = this.NativeToolNameForCall(ctx, guardrailCheckedStep, guardrailCheckedStep.payloadToolCallId);
                const failedPayload = toolName === COMPLETE_TASK_TOOL || Boolean(guardrailCheckedStep.discardHeldCompletionChange);
                this.answerNativePayloadToolCall(
                    ctx,
                    params,
                    guardrailCheckedStep,
                    failedPayload ? failReason : 'Payload change applied.',
                    failedPayload
                );
            }
            if (guardrailCheckedStep.stepToolCall) {
                AnswerNativeStepToolCall(ctx, params, guardrailCheckedStep, failReason, true);
            }
            this.AnswerNativeRetryTurn(ctx, params, guardrailCheckedStep, failReason);
        }

        return guardrailCheckedStep;
    }

    private preserveTurnMetadata<P>(
        original: BaseAgentNextStep<P>,
        candidate: BaseAgentNextStep<P>
    ): BaseAgentNextStep<P> {
        if (candidate === original) {
            return candidate;
        }
        const needNativeTurn = Boolean(original.nativeTurn && !candidate.nativeTurn);
        const needPayloadCall = Boolean(original.payloadToolCallId && !candidate.payloadToolCallId);
        const needStepCall = Boolean(original.stepToolCall && !candidate.stepToolCall);
        const needDiscardHeld = Boolean(original.discardHeldCompletionChange && !candidate.discardHeldCompletionChange);
        if (!needNativeTurn && !needPayloadCall && !needStepCall && !needDiscardHeld) {
            return candidate;
        }
        return {
            ...candidate,
            ...(needNativeTurn ? { nativeTurn: original.nativeTurn } : {}),
            ...(needPayloadCall ? { payloadToolCallId: original.payloadToolCallId } : {}),
            ...(needStepCall ? { stepToolCall: original.stepToolCall } : {}),
            ...(needDiscardHeld ? { discardHeldCompletionChange: original.discardHeldCompletionChange } : {}),
        };
    }

    private answerRetryPayloadToolCall<P>(
        ctx: AgentRunContext,
        params: ExecuteAgentParams,
        step: BaseAgentNextStep<P>
    ): boolean {
        if (!step.payloadToolCallId || !step.nativeTurn?.sendResultsNatively) {
            return false;
        }
        const toolName = this.NativeToolNameForCall(ctx, step, step.payloadToolCallId);
        const refusedPayload = toolName === COMPLETE_TASK_TOOL || Boolean(step.discardHeldCompletionChange);
        if (refusedPayload) {
            const defaultFeedback =
                toolName === COMPLETE_TASK_TOOL ? 'The task is not complete yet.' : 'Payload change rejected.';
            const feedback = step.retryInstructions || step.message || step.errorMessage || defaultFeedback;
            return this.answerNativePayloadToolCall(ctx, params, step, feedback, true);
        }
        const isPayloadOnlyTurn =
            !step.stepToolCall &&
            !step.errorMessage &&
            !step.actions?.length &&
            !step.subAgent &&
            !step.subAgents?.length;
        const isRejectedPayloadOnlyTurn =
            !step.stepToolCall &&
            Boolean(step.errorMessage) &&
            !step.actions?.length &&
            !step.subAgent &&
            !step.subAgents?.length;
        if (isRejectedPayloadOnlyTurn) {
            const feedback = step.retryInstructions || step.message || step.errorMessage || 'Payload change rejected.';
            return this.answerNativePayloadToolCall(ctx, params, step, feedback, true);
        }
        const content = isPayloadOnlyTurn ? (step.retryInstructions || 'Payload change applied.') : 'Payload change applied.';
        return this.answerNativePayloadToolCall(ctx, params, step, content, false);
    }

    private answerNativePayloadToolCall<P>(
        ctx: AgentRunContext,
        params: ExecuteAgentParams,
        step: BaseAgentNextStep<P>,
        content: string,
        isError: boolean
    ): boolean {
        if (!step.payloadToolCallId || !step.nativeTurn?.sendResultsNatively) {
            return false;
        }
        const toolName = this.NativeToolNameForCall(ctx, step, step.payloadToolCallId);
        const turnMsg = BuildToolResultTurn(
            [{ toolCallId: step.payloadToolCallId, toolName, content, isError }],
            { turnAdded: ctx.PromptTurnCount, messageType: 'action-result' }
        ) as AgentChatMessage;
        const at = ctx.ActionsHelper.LastToolCallTurnIndex(params.conversationMessages);
        if (at >= 0) {
            const answered = ctx.ActionsHelper.ToolCallIdsAnsweredAfter(params.conversationMessages, at);
            if (answered.has(step.payloadToolCallId)) {
                return false;
            }
            ctx.Hooks.InsertToolResultsAfterCallTurn(params.conversationMessages, at, turnMsg);
        } else {
            ctx.Hooks.PushToolResultTurn(params, turnMsg);
        }
        return true;
    }

    private isEmptyOrMissingNextStepLoopFailure(nextStep: BaseAgentNextStep<unknown>): boolean {
        if (nextStep.terminate || !nextStep.errorMessage) {
            return false;
        }
        if (nextStep.step === 'Failed') {
            return /no output received from model/i.test(nextStep.errorMessage);
        }
        if (nextStep.step === 'Retry') {
            return /missing nextstep is a required field when taskcomplete is false/i.test(nextStep.errorMessage);
        }
        return false;
    }

    public override NoteHeldCompletionChange<P>(
        ctx: AgentRunContext,
        heldChange: AgentPayloadChangeRequest<P> | undefined,
        step: BaseAgentNextStep<P>
    ): BaseAgentNextStep<P> {
        if (!heldChange || step.step === 'Success' || step.discardHeldCompletionChange) {
            return step;
        }
        const native =
            !!step.payloadToolCallId &&
            this.NativeToolNameForCall(ctx, step, step.payloadToolCallId) === COMPLETE_TASK_TOOL;
        const call = native ? 'complete_task call' : 'completion';
        const note =
            `The payloadChangeRequest sent with this ${call} was not applied yet: it is held, and the payload you see ` +
            `from now on includes it. It is applied together with your next ${call}. In that ${call}, send only the ` +
            `corrections, not the whole change again.`;
        const field = step.retryInstructions ? 'retryInstructions' : step.message ? 'message' : 'errorMessage';
        const { payloadChangeRequest: _held, ...rest } = step;
        return { ...rest, [field]: step[field] ? `${step[field]}\n\n${note}` : note };
    }

    public override AnswerNativeRetryTurn(
        ctx: AgentRunContext,
        params: ExecuteAgentParams,
        step: BaseAgentNextStep,
        reason: string
    ): boolean {
        const turn = step.nativeTurn;
        const messages = params.conversationMessages;
        const at = turn?.sendResultsNatively ? ctx.ActionsHelper.LastToolCallTurnIndex(messages) : -1;
        if (!turn || at < 0) {
            return false;
        }
        const answered = ctx.ActionsHelper.ToolCallIdsAnsweredAfter(messages, at);
        const calls = turn.toolCalls.filter((call) => !!call.id && !answered.has(call.id));
        if (calls.length === 0) {
            return false;
        }
        ctx.Hooks.InsertToolResultsAfterCallTurn(
            messages,
            at,
            BuildToolResultTurn(
                calls.map((call) => ({
                    toolCallId: call.id,
                    toolName: call.name,
                    content: `Not executed. ${reason}`,
                    isError: true,
                })),
                { turnAdded: ctx.PromptTurnCount, messageType: 'action-result' }
            ) as AgentChatMessage
        );
        return true;
    }

    public override DeclineTerminalAfterFailedWrite<P>(
        ctx: AgentRunContext,
        step: BaseAgentNextStep<P>,
        results: NativeToolResult[]
    ): BaseAgentNextStep<P> {
        const terminal = (step.step === 'Success' || step.step === 'Chat') && step.nativeTurn;
        if (!terminal || !results.some((r) => r.isError && step.agentToolCalls?.some((c) => c.toolCallId === r.toolCallId))) {
            return step;
        }
        const call = step.nativeTurn?.toolCalls.find((c) => {
            const kind = ctx.NativeToolBindings?.get(c.name)?.kind;
            return kind === 'complete' || kind === 'askUser';
        });
        if (call?.id) {
            results.push({
                toolCallId: call.id,
                toolName: call.name,
                isError: true,
                content: `Not executed. A write on this turn failed (see its result). Fix it, then call ${call.name} again.`,
            });
        }
        return {
            ...step,
            step: 'Retry',
            terminate: false,
            payloadToolCallId: undefined,
            message: undefined,
            responseForm: undefined,
            retryInstructions: undefined,
        };
    }

    public override NativeToolNameForCall(_ctx: AgentRunContext, step: BaseAgentNextStep, toolCallId: string): string {
        return step.nativeTurn?.toolCalls.find((c) => c.id === toolCallId)?.name ?? 'payload_change_request';
    }

    public override async ExecutePlanStep(
        ctx: AgentRunContext,
        params: ExecuteAgentParams,
        previousDecision: BaseAgentNextStep
    ): Promise<BaseAgentNextStep> {
        const planText = previousDecision.planDetails?.plan ?? '';

        const stepEntity = await ctx.Hooks.CreateStepEntity({
            stepType: 'Plan',
            stepName: 'Plan Presented for Approval',
            contextUser: params.contextUser,
            inputData: { plan: planText },
            completed: {
                success: true,
                outputData: { plan: planText },
            },
        });

        const responseForm = ctx.Hooks.BuildPlanApprovalForm(planText);
        const planPresentation: BaseAgentNextStep = {
            step: 'Plan',
            terminate: true,
            message: previousDecision.message || 'Please review the proposed plan before I proceed.',
            reasoning: previousDecision.reasoning,
            confidence: previousDecision.confidence,
            responseForm,
        };

        await ctx.Hooks.RaiseFeedbackRequest(params, stepEntity, planPresentation);
        AnswerNativeStepToolCall(ctx, params, previousDecision, 'Plan presented to user for approval.', false);

        return {
            step: 'Chat',
            terminate: true,
            message: planPresentation.message,
            reasoning: previousDecision.reasoning,
            confidence: previousDecision.confidence,
            previousPayload: previousDecision.previousPayload,
            newPayload: previousDecision.newPayload || previousDecision.previousPayload,
            responseForm,
        };
    }

    public override BuildPlanApprovalForm(ctx: AgentRunContext, planText: string): AgentResponseForm {
        return ctx.FeedbackCoordinator.BuildPlanApprovalForm(planText);
    }

    public override ResolveChildPayloadArtifactTypeID<R>(
        _ctx: AgentRunContext,
        subAgentResult: ExecuteAgentResult<R>,
        subAgentEntity?: MJAIAgentEntityExtended
    ): string | undefined {
        if (subAgentResult.payloadArtifactTypeID) {
            return subAgentResult.payloadArtifactTypeID;
        }
        const effective = subAgentEntity ? SafeResolveEffectiveAgentProperties(subAgentEntity) : undefined;
        const creationMode = effective?.ArtifactCreationMode ?? subAgentEntity?.ArtifactCreationMode;
        if (creationMode === 'Never') {
            return undefined;
        }
        return (effective?.DefaultArtifactTypeID ?? subAgentEntity?.DefaultArtifactTypeID) || undefined;
    }
}
