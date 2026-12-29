/**
 * @fileoverview Collaborator owned by {@link AgentParallelSubAgentHelper} encapsulating
 * parallel sub-agent Consult round tracking and non-Consult / over-cap Consult `Chat`
 * routing through `ValidateChatNextStep` and root-depth `RaiseFeedbackRequest`.
 *
 * @module @memberjunction/ai-agents
 */

import type {
    BaseAgentNextStep,
    ExecuteAgentParams,
} from '@memberjunction/ai-core-plus';
import type { MJAIAgentEntity } from '@memberjunction/core-entities';
import { FindChatHandlingRelationship } from '../../agent-relationship-lookup';
import { GetProviderScopedAIEngine } from '../../learning/CanonProviderCatalogCache';
import {
    GetMaxSubAgentConsultRounds,
    type SubAgentConsultRecord,
} from '../../sub-agent-consult';
import type { AgentRunContext } from '../AgentRunContext';
import { SafeResolveEffectiveAgentProperties } from '../AgentHelperResolver';
import type { ParallelSubAgentExecution } from '../base-agent-types';
import type { BaseAgentSubAgentHelper } from './BaseAgentSubAgentHelper';

interface ParallelChatCandidate<SR> {
    execution: ParallelSubAgentExecution<SR>;
    effectiveOption: MJAIAgentEntity['ChatHandlingOption'];
}

interface ValidatedParallelChatEntry<SR, SC> {
    execution: ParallelSubAgentExecution<SR>;
    validatedStep: BaseAgentNextStep<SR, SC>;
}

/**
 * Collaborator handling parallel sub-agent Consult tracking and Chat outcome resolution.
 */
export class AgentParallelSubAgentChatHelper {
    /**
     * Tracks Consult round counts and open consult records for a parallel child that ended in `Chat`.
     * In-cap rounds (`round <= maxRounds`) attach `execution.consult`; over-cap rounds attach
     * `execution.EscalatedConsult` so `OutputData.consult` is still persisted for resume reload
     * while the step escalates through `ValidateChatNextStep`.
     */
    public RecordParallelConsultState<SC, SR>(
        ctx: AgentRunContext,
        subAgentHelper: BaseAgentSubAgentHelper,
        params: ExecuteAgentParams<SC>,
        execution: ParallelSubAgentExecution<SR>
    ): void {
        const effectiveProvider = params.provider ?? ctx.ProviderToUse ?? ctx.ActiveProvider;
        const catalog = GetProviderScopedAIEngine(effectiveProvider, params.contextUser);
        const resolvedOption = ctx.Hooks.ResolveSubAgentChatHandlingOption(
            params.agent,
            execution.relationship ?? FindChatHandlingRelationship(params.agent, execution.subAgentEntity, catalog)
        );
        if (!subAgentHelper.IsSubAgentConsultActive(ctx, resolvedOption, params)) {
            return;
        }
        const round = (ctx.SubAgentConsultRounds.get(execution.subAgentEntity.ID) ?? 0) + 1;
        ctx.SubAgentConsultRounds.set(execution.subAgentEntity.ID, round);
        const maxRounds =
            SafeResolveEffectiveAgentProperties(params.agent, false, effectiveProvider, params.contextUser)?.MaxSubAgentConsultRounds ??
            params.agent.MaxSubAgentConsultRounds ??
            GetMaxSubAgentConsultRounds();
        const childRunId = execution.result.agentRun?.ID || '';
        const question = execution.result.agentRun?.Message || null;
        const consultRecord: SubAgentConsultRecord = {
            childRunId,
            subAgentId: execution.subAgentEntity.ID,
            subAgentName: execution.request.name,
            round,
            question,
        };
        if (childRunId) {
            ctx.OpenSubAgentConsults.set(childRunId, consultRecord);
        }
        if (round <= maxRounds) {
            execution.consult = consultRecord;
            execution.maxConsultRounds = maxRounds;
        } else {
            execution.EscalatedConsult = consultRecord;
        }
    }

    /**
     * Routes all non-Consult and over-cap Consult parallel child `Chat` results through
     * `ValidateChatNextStep`, raises a single feedback request at root depth when propagating
     * `Chat`, and reconciles sibling outcomes without breaking active in-cap Consult rounds.
     *
     * Parent `Success` validation runs at most once per parallel batch and is skipped when
     * another sibling failed, propagated `Chat`, requested `Retry`, or holds an active Consult.
     */
    public async ResolveParallelChatOutcome<SC, SR>(
        ctx: AgentRunContext,
        subAgentHelper: BaseAgentSubAgentHelper,
        params: ExecuteAgentParams<SC>,
        previousDecision: BaseAgentNextStep<SR, SC>,
        allExecutions: ParallelSubAgentExecution<SR>[],
        mergedPayload: SR,
        anyFailure: boolean
    ): Promise<BaseAgentNextStep<SR, SC> | undefined> {
        const unresolvedChats = allExecutions.filter(
            (e) => e.result.agentRun?.FinalStep === 'Chat' && !e.consult
        );
        if (unresolvedChats.length === 0) {
            return undefined;
        }

        const effectiveProvider = params.provider ?? ctx.ProviderToUse ?? ctx.ActiveProvider;
        const catalog = GetProviderScopedAIEngine(effectiveProvider, params.contextUser);
        const candidates: ParallelChatCandidate<SR>[] = unresolvedChats.map((execution) => {
            const chatRelationship =
                execution.relationship ?? FindChatHandlingRelationship(params.agent, execution.subAgentEntity, catalog);
            const effectiveOption = subAgentHelper.EffectiveSubAgentChatHandlingOption(
                ctx,
                params.agent,
                chatRelationship,
                params
            );
            return { execution, effectiveOption };
        });

        const nonSuccessCandidates = candidates.filter((c) => c.effectiveOption !== 'Success');
        const successCandidates = candidates.filter((c) => c.effectiveOption === 'Success');

        let currentPayload: SR = mergedPayload;
        const validatedEntries: ValidatedParallelChatEntry<SR, SC>[] = [];
        for (const candidate of nonSuccessCandidates) {
            const validatedStep = await this.validateParallelChatExecution(
                ctx,
                params,
                previousDecision,
                candidate,
                currentPayload
            );
            candidate.execution.ValidatedChatStep = validatedStep as BaseAgentNextStep<SR, unknown>;
            currentPayload = validatedStep.newPayload ?? currentPayload;
            validatedEntries.push({ execution: candidate.execution, validatedStep });
        }

        const phase1Outcome = await this.reconcileNonSuccessChatEntries(
            ctx,
            params,
            previousDecision,
            allExecutions,
            validatedEntries,
            currentPayload,
            anyFailure
        );
        if (phase1Outcome !== 'continue') {
            return phase1Outcome;
        }

        const hasActiveConsult = allExecutions.some((e) => Boolean(e.consult));
        if (hasActiveConsult) {
            return undefined;
        }

        if (successCandidates.length > 0) {
            return await this.validateSuccessChatBatch(
                ctx,
                params,
                previousDecision,
                allExecutions,
                successCandidates,
                currentPayload
            );
        }

        const phase1Success = validatedEntries.find((entry) => entry.validatedStep.step === 'Success');
        if (phase1Success) {
            return {
                ...phase1Success.validatedStep,
                newPayload: currentPayload,
                previousPayload: previousDecision.newPayload,
            };
        }

        return undefined;
    }

    /**
     * Constructs the candidate `Chat` step for a single parallel child execution,
     * mirroring the shape passed to `ValidateChatNextStep` in `HandleSingleSubAgentChatStep`.
     */
    private buildParallelChatStep<SC, SR>(
        ctx: AgentRunContext,
        previousDecision: BaseAgentNextStep<SR, SC>,
        execution: ParallelSubAgentExecution<SR>,
        currentPayload: SR
    ): BaseAgentNextStep<SR, SC> {
        const childPayloadArtifactTypeID = execution.relationship
            ? undefined
            : ctx.Hooks.ResolveChildPayloadArtifactTypeID(execution.result, execution.subAgentEntity);
        return {
            step: 'Chat',
            terminate: true,
            message: execution.result.agentRun?.Message || undefined,
            previousPayload: previousDecision.newPayload,
            newPayload: currentPayload,
            responseForm: execution.result.responseForm,
            actionableCommands: execution.result.actionableCommands,
            automaticCommands: execution.result.automaticCommands,
            artifactDirective: previousDecision.artifactDirective ?? execution.result.artifactDirective,
            payloadArtifactTypeID: previousDecision.payloadArtifactTypeID ?? childPayloadArtifactTypeID,
        };
    }

    /**
     * Constructs the single candidate `Chat` step used to validate a batch of one or more
     * `Success`-remapped parallel child `Chat` executions against parent final validation once.
     */
    private buildSuccessBatchChatStep<SC, SR>(
        ctx: AgentRunContext,
        previousDecision: BaseAgentNextStep<SR, SC>,
        successCandidates: ParallelChatCandidate<SR>[],
        currentPayload: SR
    ): BaseAgentNextStep<SR, SC> {
        const primary = successCandidates[0].execution;
        if (successCandidates.length === 1) {
            return this.buildParallelChatStep(ctx, previousDecision, primary, currentPayload);
        }
        const combinedMessage =
            successCandidates
                .map((candidate) => candidate.execution.result.agentRun?.Message)
                .filter((msg): msg is string => Boolean(msg && msg.trim()))
                .join('\n\n') || undefined;
        const firstResponseForm = successCandidates.find((c) => c.execution.result.responseForm)?.execution.result.responseForm;
        const combinedActionable = successCandidates.flatMap((c) => c.execution.result.actionableCommands ?? []);
        const combinedAutomatic = successCandidates.flatMap((c) => c.execution.result.automaticCommands ?? []);
        const firstArtifactDirective = successCandidates.find((c) => c.execution.result.artifactDirective)?.execution.result.artifactDirective;
        let firstChildPayloadArtifactTypeID: string | undefined;
        for (const candidate of successCandidates) {
            if (!candidate.execution.relationship) {
                firstChildPayloadArtifactTypeID = ctx.Hooks.ResolveChildPayloadArtifactTypeID(
                    candidate.execution.result,
                    candidate.execution.subAgentEntity
                );
                if (firstChildPayloadArtifactTypeID) break;
            }
        }
        return {
            step: 'Chat',
            terminate: true,
            message: combinedMessage,
            previousPayload: previousDecision.newPayload,
            newPayload: currentPayload,
            responseForm: firstResponseForm,
            actionableCommands: combinedActionable.length > 0 ? combinedActionable : undefined,
            automaticCommands: combinedAutomatic.length > 0 ? combinedAutomatic : undefined,
            artifactDirective: previousDecision.artifactDirective ?? firstArtifactDirective,
            payloadArtifactTypeID: previousDecision.payloadArtifactTypeID ?? firstChildPayloadArtifactTypeID,
        };
    }

    /**
     * Validates a single non-Success parallel child `Chat` result via `ValidateChatNextStep`,
     * threading the latest validated payload forward so validator payload mutations are preserved.
     */
    private async validateParallelChatExecution<SC, SR>(
        ctx: AgentRunContext,
        params: ExecuteAgentParams<SC>,
        previousDecision: BaseAgentNextStep<SR, SC>,
        candidate: ParallelChatCandidate<SR>,
        currentPayload: SR
    ): Promise<BaseAgentNextStep<SR, SC>> {
        const chatStep = this.buildParallelChatStep(ctx, previousDecision, candidate.execution, currentPayload);
        return await ctx.Hooks.ValidateChatNextStep(
            params,
            chatStep,
            currentPayload,
            ctx.AgentRun!,
            candidate.execution.stepEntity!,
            candidate.effectiveOption
        );
    }

    /**
     * Builds the parent `Chat` next step when one or more parallel children escalate to `Chat`,
     * preserving the latest validated payload and combining messages/commands across siblings.
     */
    private buildPropagatedParallelChatStep<SC, SR>(
        chatEntries: ValidatedParallelChatEntry<SR, SC>[],
        previousDecision: BaseAgentNextStep<SR, SC>,
        fallbackPayload: SR
    ): BaseAgentNextStep<SR, SC> {
        const primary = chatEntries[0].validatedStep;
        const resolvedPayload =
            chatEntries[chatEntries.length - 1].validatedStep.newPayload ?? fallbackPayload;
        if (chatEntries.length === 1) {
            return {
                ...primary,
                newPayload: resolvedPayload,
                previousPayload: previousDecision.newPayload,
            };
        }
        const combinedMessage =
            chatEntries
                .map((entry) => entry.validatedStep.message)
                .filter((msg): msg is string => Boolean(msg && msg.trim()))
                .join('\n\n') || undefined;
        const firstResponseForm = chatEntries.find((entry) => entry.validatedStep.responseForm)?.validatedStep.responseForm;
        const combinedActionable = chatEntries.flatMap((entry) => entry.validatedStep.actionableCommands ?? []);
        const combinedAutomatic = chatEntries.flatMap((entry) => entry.validatedStep.automaticCommands ?? []);
        return {
            ...primary,
            message: combinedMessage,
            responseForm: firstResponseForm,
            actionableCommands: combinedActionable.length > 0 ? combinedActionable : undefined,
            automaticCommands: combinedAutomatic.length > 0 ? combinedAutomatic : undefined,
            newPayload: resolvedPayload,
            previousPayload: previousDecision.newPayload,
        };
    }

    /**
     * Shapes a validated `Retry` step from parallel sub-agent chat handling, preserving
     * validator payload updates and `retryInstructions` while recording `FinalPayloadObject`.
     */
    private buildParallelRetryStep<SC, SR>(
        ctx: AgentRunContext,
        previousDecision: BaseAgentNextStep<SR, SC>,
        allExecutions: ParallelSubAgentExecution<SR>[],
        validatedStep: BaseAgentNextStep<SR, SC>,
        resolvedPayload: SR
    ): BaseAgentNextStep<SR, SC> {
        if (ctx.AgentRun) {
            ctx.AgentRun.FinalPayloadObject = resolvedPayload;
        }
        const subAgentNames = allExecutions.map((e) => e.request.name).join(', ');
        return {
            ...validatedStep,
            step: 'Retry',
            terminate: false,
            retryReason: `Reviewing results from ${subAgentNames}`,
            artifactDirective: previousDecision.artifactDirective,
            payloadArtifactTypeID: previousDecision.payloadArtifactTypeID,
            newPayload: resolvedPayload,
            previousPayload: previousDecision.newPayload,
        };
    }

    /**
     * Reconciles validated non-`Success` parallel chat entries by precedence (`Chat` > `Failed` >
     * sibling failure > `Retry`). Returns `'continue'` when no higher-precedence outcome applies.
     */
    private async reconcileNonSuccessChatEntries<SC, SR>(
        ctx: AgentRunContext,
        params: ExecuteAgentParams<SC>,
        previousDecision: BaseAgentNextStep<SR, SC>,
        allExecutions: ParallelSubAgentExecution<SR>[],
        validatedEntries: ValidatedParallelChatEntry<SR, SC>[],
        currentPayload: SR,
        anyFailure: boolean
    ): Promise<BaseAgentNextStep<SR, SC> | undefined | 'continue'> {
        const chatEntries = validatedEntries.filter((entry) => entry.validatedStep.step === 'Chat');
        if (chatEntries.length > 0) {
            const finalChatStep = this.buildPropagatedParallelChatStep(chatEntries, previousDecision, currentPayload);
            const primaryStepEntity = chatEntries[0].execution.stepEntity;
            if (ctx.Depth === 0 && primaryStepEntity) {
                await ctx.Hooks.RaiseFeedbackRequest(params, primaryStepEntity, finalChatStep);
            }
            return finalChatStep;
        }

        const failedEntry = validatedEntries.find((entry) => entry.validatedStep.step === 'Failed');
        if (failedEntry) {
            return {
                ...failedEntry.validatedStep,
                newPayload: currentPayload,
                previousPayload: previousDecision.newPayload,
            };
        }

        if (anyFailure) {
            return undefined;
        }

        const retryEntry = validatedEntries.find((entry) => entry.validatedStep.step === 'Retry');
        if (retryEntry) {
            return this.buildParallelRetryStep(
                ctx,
                previousDecision,
                allExecutions,
                retryEntry.validatedStep,
                currentPayload
            );
        }

        return 'continue';
    }

    /**
     * Runs parent `Success` validation at most once for all `Success`-remapped parallel child
     * `Chat` results in the batch so validation retry budgets are consumed once per turn.
     */
    private async validateSuccessChatBatch<SC, SR>(
        ctx: AgentRunContext,
        params: ExecuteAgentParams<SC>,
        previousDecision: BaseAgentNextStep<SR, SC>,
        allExecutions: ParallelSubAgentExecution<SR>[],
        successCandidates: ParallelChatCandidate<SR>[],
        currentPayload: SR
    ): Promise<BaseAgentNextStep<SR, SC>> {
        const primary = successCandidates[0].execution;
        const batchChatStep = this.buildSuccessBatchChatStep(ctx, previousDecision, successCandidates, currentPayload);
        const validatedStep = await ctx.Hooks.ValidateChatNextStep(
            params,
            batchChatStep,
            currentPayload,
            ctx.AgentRun!,
            primary.stepEntity!,
            'Success'
        );
        for (const candidate of successCandidates) {
            candidate.execution.ValidatedChatStep = validatedStep as BaseAgentNextStep<SR, unknown>;
        }
        const resolvedPayload = validatedStep.newPayload ?? currentPayload;
        if (validatedStep.step === 'Chat') {
            const finalChatStep: BaseAgentNextStep<SR, SC> = {
                ...validatedStep,
                newPayload: resolvedPayload,
                previousPayload: previousDecision.newPayload,
            };
            if (ctx.Depth === 0 && primary.stepEntity) {
                await ctx.Hooks.RaiseFeedbackRequest(params, primary.stepEntity, finalChatStep);
            }
            return finalChatStep;
        }
        if (validatedStep.step === 'Retry') {
            return this.buildParallelRetryStep(ctx, previousDecision, allExecutions, validatedStep, resolvedPayload);
        }
        return {
            ...validatedStep,
            newPayload: resolvedPayload,
            previousPayload: previousDecision.newPayload,
        };
    }
}
