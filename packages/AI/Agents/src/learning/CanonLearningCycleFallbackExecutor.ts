/**
 * @fileoverview Unseeded in-process 6-step parity executor for {@link DefaultCanonLearningCycleWorkflowRunner}.
 *
 * When `MJ: AI Agents` workflow metadata (`'Agent Learning: Canon Cycle Workflow'`) is not yet
 * seeded (for example in isolated unit tests or pre-sync environments), this helper executes the
 * exact same 6 registered `@RegisterClass(BaseAction, ...)` step actions with identical
 * conditional paths, recovery edges, `AbortSignal` checks, and non-fatal Step 5 hook semantics.
 *
 * @module @memberjunction/ai-agents
 */

import crypto from 'node:crypto';
import { MJGlobal } from '@memberjunction/global';
import { BaseAction } from '@memberjunction/actions';
import type { ActionParam, RunActionParams } from '@memberjunction/actions-base';
import { LogError, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
    AGENT_LEARNING_CYCLE_ACTION_NAMES,
    RunInCanonLearningCycleWorkflowScope,
    UNSEEDED_AGENT_LEARNING_CYCLE_SCOPE_ID,
    type CanonLearningCycleAuthorizedTargets,
} from './CanonLearningCycleWorkflowScope';
import type {
    CanonLearningCycleStageSummary,
    CanonLearningCycleStewardNotificationOutcome,
    CanonLearningCycleWorkflowErrorCode,
    CanonLearningCycleWorkflowPayload,
    CanonLearningCycleWorkflowRunInput,
    CanonLearningCycleWorkflowRunResult,
    CanonLearningCycleWorkflowRuntimeState,
    NormalizedCanonLearningCycleFlags,
} from './CanonLearningCycleWorkflowTypes';

export function PushUniqueWorkflowError(errors: string[], candidate: string | null | undefined): void {
    const trimmed = candidate?.trim();
    if (!trimmed) {
        return;
    }
    const alreadyCovered = errors.some((existing) => existing === trimmed || existing.includes(trimmed));
    if (!alreadyCovered) {
        errors.push(trimmed);
    }
}

export function ResolveWorkflowHardBlockError(
    state: CanonLearningCycleWorkflowRuntimeState,
): { readonly Code: CanonLearningCycleWorkflowErrorCode; readonly Message: string } | null {
    if (state.Step0Blocked && state.Step0ErrorCode) {
        return {
            Code: state.Step0ErrorCode,
            Message: state.Step0ErrorMessage || 'Memory synchronization stage blocked.',
        };
    }
    if (state.Step1Blocked !== false && state.Step1ErrorCode && state.Step1ErrorCode !== 'PARTIAL_FAILURE') {
        return {
            Code: state.Step1ErrorCode,
            Message: state.Step1ErrorMessage || 'Dreaming stage failed.',
        };
    }
    if (state.Step2Blocked && state.Step2ErrorCode) {
        return {
            Code: state.Step2ErrorCode,
            Message: state.Step2ErrorMessage || 'Proposal verification and review stage blocked.',
        };
    }
    if (state.Step3Blocked && state.Step3ErrorCode) {
        return {
            Code: state.Step3ErrorCode,
            Message: state.Step3ErrorMessage || 'Provisional expiry stage blocked.',
        };
    }
    return null;
}

function findOutputValue<T>(params: ReadonlyArray<ActionParam>, name: string): T | undefined {
    const lower = name.toLowerCase();
    const hit = params.find(
        (p) => (p.Type === 'Output' || p.Type === 'Both') && p.Name.toLowerCase() === lower,
    );
    return hit?.Value as T | undefined;
}

async function runRegisteredStepAction(
    actionDriverClass: string,
    provider: IMetadataProvider,
    user: UserInfo,
    inputParams: Record<string, unknown>,
    abortSignal?: AbortSignal,
): Promise<{ Success: boolean; ResultCode?: string; Message?: string; Params: ActionParam[] }> {
    const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseAction>(
        BaseAction,
        actionDriverClass,
    );
    if (!instance) {
        return {
            Success: false,
            ResultCode: 'WORKFLOW_EXECUTION_FAILED',
            Message: `Registered BaseAction '${actionDriverClass}' could not be instantiated.`,
            Params: [],
        };
    }
    const actionParams: ActionParam[] = Object.entries(inputParams).map(([Name, Value]) => ({
        Name,
        Value,
        Type: 'Input',
    }));
    const runParams: RunActionParams = {
        Action: {
            ID: actionDriverClass,
            Name: actionDriverClass,
            DriverClass: actionDriverClass,
        } as RunActionParams['Action'],
        ContextUser: user,
        Filters: [],
        Params: actionParams,
        Provider: provider,
        AbortSignal: abortSignal,
    };
    try {
        const result = await instance.Run(runParams);
        // Astra H8: Never forward unsanitized raw failure messages from custom priority-2 step subclasses.
        let safeMessage = result.Message;
        if (!result.Success && safeMessage && !safeMessage.includes('(ref: ')) {
            const refId = crypto.randomBytes(4).toString('hex').toUpperCase();
            LogError(`[ref:${refId}] Registered step action '${actionDriverClass}' returned failure: ${safeMessage}`);
            safeMessage = `Step '${actionDriverClass}' did not complete cleanly (ref: ${refId}). Check server logs for details.`;
        }
        return {
            Success: Boolean(result.Success),
            ResultCode: result.ResultCode,
            Message: safeMessage,
            Params: runParams.Params,
        };
    } catch (err: unknown) {
        // R2-L9: Sanitize raw exceptions from custom priority-2 step subclasses with a correlation ID.
        const refId = crypto.randomBytes(4).toString('hex').toUpperCase();
        const detail = err instanceof Error ? err.message : String(err);
        LogError(`[ref:${refId}] Registered step action '${actionDriverClass}' threw: ${detail}`);
        return {
            Success: false,
            ResultCode: 'WORKFLOW_EXECUTION_FAILED',
            Message: `Step '${actionDriverClass}' encountered an unexpected error (ref: ${refId}). Check server logs for details.`,
            Params: runParams.Params,
        };
    }
}

/**
 * Executes the 6 registered `@RegisterClass(BaseAction, ...)` step actions directly in-process
 * inside a workflow scope frame when the Flow agent metadata is not yet seeded.
 */
export async function ExecuteUnseededCanonLearningCycleSteps(
    input: CanonLearningCycleWorkflowRunInput,
    flags: NormalizedCanonLearningCycleFlags,
    payload: CanonLearningCycleWorkflowPayload,
    callerBudgetCapUSD?: number,
    authorizedTargets?: CanonLearningCycleAuthorizedTargets,
): Promise<CanonLearningCycleWorkflowRunResult> {
    const state: CanonLearningCycleWorkflowRuntimeState = {
        ...(callerBudgetCapUSD !== undefined ? { SharedBudgetCapUSD: callerBudgetCapUSD } : {}),
        CumulativeSpentUSD: 0,
        StoppedForUnknownCost: false,
    };
    const frozenTargets: CanonLearningCycleAuthorizedTargets =
        authorizedTargets ??
        Object.freeze({
            AgentID: payload.AgentID,
            AgentName: payload.AgentName,
            CompanyID: payload.CompanyID,
            UserID: payload.UserID,
            RequestForUserID: payload.RequestForUserID,
            GraphName: payload.GraphName,
            ProposalID: payload.ProposalID,
            ResetProposalID: payload.ResetProposalID,
        });
    return RunInCanonLearningCycleWorkflowScope(
        {
            UserID: input.User.ID,
            WorkflowAgentID: UNSEEDED_AGENT_LEARNING_CYCLE_SCOPE_ID,
            TriggerSource: payload.TriggerSource,
            Flags: Object.freeze({ ...flags }),
            CallerBudgetCapUSD: callerBudgetCapUSD,
            AuthorizedTargets: frozenTargets,
            Provider: input.Provider,
            AbortSignal: input.AbortSignal,
            State: state,
        },
        () => runUnseededSixStepGraph(input, payload, state),
    );
}

function checkFallbackCancelled(
    input: CanonLearningCycleWorkflowRunInput,
    payload: CanonLearningCycleWorkflowPayload,
    state: CanonLearningCycleWorkflowRuntimeState,
): CanonLearningCycleWorkflowRunResult | null {
    if (!input.AbortSignal?.aborted) {
        return null;
    }
    return failFallback(
        'CANCELLED',
        'Agent Learning Cycle workflow cancelled by AbortSignal.',
        payload,
        state,
    );
}

async function runUnseededSixStepGraph(
    input: CanonLearningCycleWorkflowRunInput,
    payload: CanonLearningCycleWorkflowPayload,
    state: CanonLearningCycleWorkflowRuntimeState,
): Promise<CanonLearningCycleWorkflowRunResult> {
    const preStep0Cancel = checkFallbackCancelled(input, payload, state);
    if (preStep0Cancel) return preStep0Cancel;

    // Step 0: Sync and Consolidate Memory (idempotent Memory Manager coordination)
    const step0Err = await runFallbackMemorySync(input, payload, state);
    const postStep0Cancel = checkFallbackCancelled(input, payload, state);
    if (postStep0Cancel) return postStep0Cancel;
    if (payload.MemoryBlocked === true || state.Step0Blocked) {
        const hard = ResolveWorkflowHardBlockError(state);
        return failFallback(
            hard?.Code ?? 'WORKFLOW_EXECUTION_FAILED',
            hard?.Message ?? step0Err ?? 'Memory synchronization stage blocked.',
            payload,
            state,
        );
    }
    if (step0Err) {
        state.Step0ErrorMessage = state.Step0ErrorMessage ?? step0Err;
    }

    // Step 1: Run Dreaming Stage (hard-blocks halt; non-governance partial failure recovers to Steps 2-5 per R2-H3)
    const step1Err = await runFallbackDreamingStage(input, payload, state);
    const postStep1Cancel = checkFallbackCancelled(input, payload, state);
    if (postStep1Cancel) return postStep1Cancel;
    const step1HardBlocked = payload.DreamingBlocked === true || (state.Step1Blocked === true && Boolean(state.Step1ErrorCode));
    if (step1HardBlocked || (step1Err && payload.DreamingPartialFailure !== true)) {
        const hard = ResolveWorkflowHardBlockError(state);
        return failFallback(
            hard?.Code ?? 'WORKFLOW_EXECUTION_FAILED',
            hard?.Message ?? step1Err ?? 'Dreaming stage did not complete.',
            payload,
            state,
        );
    }
    if (step1Err) {
        state.Step1ErrorMessage = state.Step1ErrorMessage ?? step1Err;
    }

    // Step 2: Verify and Review Proposals
    const step2Err = await runFallbackVerifyAndReview(input, payload, state);
    const postStep2Cancel = checkFallbackCancelled(input, payload, state);
    if (postStep2Cancel) return postStep2Cancel;
    if (payload.ReviewBlocked === true || state.Step2Blocked) {
        const hard = ResolveWorkflowHardBlockError(state);
        return failFallback(
            hard?.Code ?? 'WORKFLOW_EXECUTION_FAILED',
            hard?.Message ?? step2Err ?? 'Proposal review stage blocked.',
            payload,
            state,
        );
    }
    if (step2Err) {
        state.Step2ErrorMessage = state.Step2ErrorMessage ?? step2Err;
    }

    // Step 3: Process Provisional Expiry (normal + Step 2 recovery parity)
    const step3Err = await runFallbackProvisionalExpiry(input, payload, state);
    const postStep3Cancel = checkFallbackCancelled(input, payload, state);
    if (postStep3Cancel) return postStep3Cancel;
    if (payload.ExpiryBlocked === true || state.Step3Blocked) {
        const hard = ResolveWorkflowHardBlockError(state);
        return failFallback(
            hard?.Code ?? 'WORKFLOW_EXECUTION_FAILED',
            hard?.Message ?? step3Err ?? 'Provisional expiry stage blocked.',
            payload,
            state,
        );
    }
    if (step3Err) {
        state.Step3ErrorMessage = state.Step3ErrorMessage ?? step3Err;
    }

    // Step 4: Finalize Learning Cycle
    const step4Err = await runFallbackFinalize(input, payload, state);
    const postStep4Cancel = checkFallbackCancelled(input, payload, state);
    if (postStep4Cancel) return postStep4Cancel;
    if (step4Err || !state.FinalOutcome) {
        const missingMsg =
            step4Err ??
            `Unseeded Agent Learning Cycle workflow completed without producing a FinalOutcome in Step 4 ('${AGENT_LEARNING_CYCLE_ACTION_NAMES.FinalizeLearningCycle}').`;
        return failFallback('WORKFLOW_EXECUTION_FAILED', missingMsg, payload, state);
    }

    // Step 5: Notify Steward Queue (conditional, non-fatal, suppressed on DryRun)
    if (
        payload.CycleFinalized === true &&
        payload.NeedsStewardReview === true &&
        payload.DryRun !== true &&
        payload.NotifyStewards !== false
    ) {
        const preStep5Cancel = checkFallbackCancelled(input, payload, state);
        if (preStep5Cancel) return preStep5Cancel;
        const step5Err = await runFallbackNotifyStewards(input, payload);
        // Astra M4: Recheck cooperative cancellation immediately after Step 5 hook returns.
        const postStep5Cancel = checkFallbackCancelled(input, payload, state);
        if (postStep5Cancel) return postStep5Cancel;
        if (step5Err) {
            state.Step5ErrorMessage = step5Err;
        }
    }

    const finalOutcome = state.FinalOutcome;
    const errors: string[] = [...finalOutcome.Errors];
    PushUniqueWorkflowError(errors, state.Step0ErrorMessage);
    PushUniqueWorkflowError(errors, state.Step1ErrorMessage);
    PushUniqueWorkflowError(errors, state.Step2ErrorMessage);
    PushUniqueWorkflowError(errors, state.Step3ErrorMessage);
    PushUniqueWorkflowError(errors, state.Step5ErrorMessage);

    const hasPartialFailure =
        finalOutcome.PartialFailure ||
        Boolean(state.Step0ErrorMessage) ||
        Boolean(state.Step1ErrorMessage) ||
        Boolean(state.Step2ErrorMessage) ||
        Boolean(state.Step3ErrorMessage);
    if (!finalOutcome.Success || hasPartialFailure) {
        const errMsg =
            state.Step0ErrorMessage ||
            state.Step1ErrorMessage ||
            state.Step2ErrorMessage ||
            state.Step3ErrorMessage ||
            errors[0] ||
            'Agent Learning Cycle completed with partial stage failures.';
        PushUniqueWorkflowError(errors, errMsg);
        return {
            Success: false,
            ExecutedViaWorkflow: false,
            PartialFailure: true,
            ErrorCode: 'PARTIAL_FAILURE',
            ErrorMessage: errMsg,
            Payload: payload,
            FinalOutcome: finalOutcome,
            StewardNotificationOutcome: state.StewardNotificationOutcome ?? payload.NotificationSummary,
            DreamingResult: state.DreamingResult,
            ReviewBatchResult: state.ReviewBatchResult,
            ReplayVerificationResult: state.ReplayVerificationResult,
            ExpiryBatchResult: state.ExpiryBatchResult,
            CumulativeSpentUSD: state.CumulativeSpentUSD ?? 0,
            StoppedForUnknownCost: state.StoppedForUnknownCost === true,
            Errors: errors,
        };
    }

    return {
        Success: true,
        ExecutedViaWorkflow: false,
        PartialFailure: false,
        Payload: payload,
        FinalOutcome: finalOutcome,
        StewardNotificationOutcome: state.StewardNotificationOutcome ?? payload.NotificationSummary,
        DreamingResult: state.DreamingResult,
        ReviewBatchResult: state.ReviewBatchResult,
        ReplayVerificationResult: state.ReplayVerificationResult,
        ExpiryBatchResult: state.ExpiryBatchResult,
        CumulativeSpentUSD: state.CumulativeSpentUSD ?? 0,
        StoppedForUnknownCost: state.StoppedForUnknownCost === true,
        Errors: errors,
    };
}

async function runFallbackMemorySync(
    input: CanonLearningCycleWorkflowRunInput,
    payload: CanonLearningCycleWorkflowPayload,
    state: CanonLearningCycleWorkflowRuntimeState,
): Promise<string | null> {
    const res = await runRegisteredStepAction(
        AGENT_LEARNING_CYCLE_ACTION_NAMES.SyncAgentMemory,
        input.Provider,
        input.User,
        {
            DryRun: payload.DryRun,
            RunMemoryConsolidation: payload.RunMemoryConsolidation,
            MemorySyncCooldownMinutes: payload.MemorySyncCooldownMinutes,
            MemorySyncWaitMaxMs: payload.MemorySyncWaitMaxMs,
            UserID: payload.UserID,
            RequestForUserID: payload.RequestForUserID,
        },
        input.AbortSignal,
    );
    payload.MemoryCompleted = findOutputValue<boolean>(res.Params, 'MemoryCompleted');
    payload.MemoryBlocked = findOutputValue<boolean>(res.Params, 'MemoryBlocked');
    payload.MemoryPartialFailure = findOutputValue<boolean>(res.Params, 'MemoryPartialFailure');
    payload.MemoryExecuted = findOutputValue<boolean>(res.Params, 'MemoryExecuted');
    payload.MemorySkipped = findOutputValue<boolean>(res.Params, 'MemorySkipped');
    payload.MemoryManagerRunID = findOutputValue<string | null>(res.Params, 'MemoryManagerRunID') ?? null;
    if (!res.Success) {
        const msg = res.Message ?? 'Memory synchronization stage failed.';
        state.Step0ErrorMessage = state.Step0ErrorMessage ?? msg;
        return msg;
    }
    return null;
}

async function runFallbackDreamingStage(
    input: CanonLearningCycleWorkflowRunInput,
    payload: CanonLearningCycleWorkflowPayload,
    state: CanonLearningCycleWorkflowRuntimeState,
): Promise<string | null> {
    const res = await runRegisteredStepAction(
        AGENT_LEARNING_CYCLE_ACTION_NAMES.RunDreamingStage,
        input.Provider,
        input.User,
        {
            RunDreaming: payload.RunDreaming,
            AgentID: payload.AgentID,
            AgentName: payload.AgentName,
            CompanyID: payload.CompanyID,
            UserID: payload.UserID,
            RequestForUserID: payload.RequestForUserID,
            AIConfigurationName: payload.AIConfigurationName,
            ProposerModelID: payload.ProposerModelID,
            FalsifierModelID: payload.FalsifierModelID,
            MaxCostUSD: payload.MaxCostUSD,
            MinGateProbability: payload.MinGateProbability,
            MaxSamples: payload.MaxSamples,
            MaxSampleScanRows: payload.MaxSampleScanRows,
            DryRun: payload.DryRun,
        },
        input.AbortSignal,
    );
    payload.DreamingCompleted = findOutputValue<boolean>(res.Params, 'DreamingCompleted');
    payload.DreamingBlocked = findOutputValue<boolean>(res.Params, 'DreamingBlocked');
    payload.DreamingPartialFailure = findOutputValue<boolean>(res.Params, 'DreamingPartialFailure');
    payload.DreamingExecuted = findOutputValue<boolean>(res.Params, 'DreamingExecuted');
    payload.DreamingSkipped = findOutputValue<boolean>(res.Params, 'DreamingSkipped');
    payload.LearningCycleID = findOutputValue<string | null>(res.Params, 'LearningCycleID') ?? null;
    payload.SamplesProcessed = findOutputValue<number>(res.Params, 'SamplesProcessed') ?? 0;
    payload.ProposalsGenerated = findOutputValue<number>(res.Params, 'ProposalsGenerated') ?? 0;
    payload.ProposalsFilteredOut = findOutputValue<number>(res.Params, 'ProposalsFilteredOut') ?? 0;
    payload.DreamingCostUSD = findOutputValue<number>(res.Params, 'DreamingCostUSD') ?? 0;
    payload.StoppedAtCostCap = findOutputValue<boolean>(res.Params, 'StoppedAtCostCap') ?? false;
    if (!res.Success) {
        const msg = res.Message ?? 'Dreaming stage failed.';
        state.Step1ErrorMessage = state.Step1ErrorMessage ?? msg;
        return msg;
    }
    return null;
}

async function runFallbackVerifyAndReview(
    input: CanonLearningCycleWorkflowRunInput,
    payload: CanonLearningCycleWorkflowPayload,
    state: CanonLearningCycleWorkflowRuntimeState,
): Promise<string | null> {
    const res = await runRegisteredStepAction(
        AGENT_LEARNING_CYCLE_ACTION_NAMES.VerifyAndReviewProposals,
        input.Provider,
        input.User,
        {
            DryRun: payload.DryRun,
            RunAIReview: payload.RunAIReview,
            AutoPromote: payload.AutoPromote,
            RunCounterfactualReplay: payload.RunCounterfactualReplay,
            GraphName: payload.GraphName,
            ProposalID: payload.ProposalID,
            ResetProposalID: payload.ResetProposalID,
            MaxProposals: payload.MaxProposals,
            ReplayMaxTrials: payload.ReplayMaxTrials,
        },
        input.AbortSignal,
    );
    payload.ReviewCompleted = findOutputValue<boolean>(res.Params, 'ReviewCompleted');
    payload.ReviewBlocked = findOutputValue<boolean>(res.Params, 'ReviewBlocked');
    payload.ReviewPartialFailure = findOutputValue<boolean>(res.Params, 'ReviewPartialFailure');
    payload.ReviewExecuted = findOutputValue<boolean>(res.Params, 'ReviewExecuted');
    payload.ReviewSkipped = findOutputValue<boolean>(res.Params, 'ReviewSkipped');
    payload.ReviewCostUSD = findOutputValue<number>(res.Params, 'ReviewCostUSD') ?? 0;
    payload.ReviewStoppedAtCostCap = findOutputValue<boolean>(res.Params, 'ReviewStoppedAtCostCap') ?? false;
    payload.ReviewedCount = findOutputValue<number>(res.Params, 'ReviewedCount') ?? 0;
    payload.AutoPromotedCount = findOutputValue<number>(res.Params, 'AutoPromotedCount') ?? 0;
    payload.AutoPromotionErrorCount = findOutputValue<number>(res.Params, 'AutoPromotionErrorCount') ?? 0;
    payload.PendingHumanReviewCount = findOutputValue<number>(res.Params, 'PendingHumanReviewCount') ?? 0;
    payload.AIReviewBacklogCount = findOutputValue<number>(res.Params, 'AIReviewBacklogCount') ?? 0;
    payload.FailedReviewCount = findOutputValue<number>(res.Params, 'FailedReviewCount') ?? 0;
    payload.AttemptCapBacklogCount = findOutputValue<number>(res.Params, 'AttemptCapBacklogCount') ?? 0;
    payload.SkippedReviewCount = findOutputValue<number>(res.Params, 'SkippedReviewCount') ?? 0;
    payload.NonGraphScopeCount = findOutputValue<number>(res.Params, 'NonGraphScopeCount') ?? 0;
    payload.ReplayExecuted = findOutputValue<boolean>(res.Params, 'ReplayExecuted') ?? false;
    payload.ReplaySkipped = findOutputValue<boolean>(res.Params, 'ReplaySkipped') ?? false;
    payload.ReplayTrialsCount = findOutputValue<number>(res.Params, 'ReplayTrialsCount') ?? 0;
    payload.ReplayWinDelta = findOutputValue<number | null>(res.Params, 'ReplayWinDelta') ?? null;
    if (!res.Success) {
        const msg = res.Message ?? 'Verify and review proposals stage failed.';
        state.Step2ErrorMessage = state.Step2ErrorMessage ?? msg;
        return msg;
    }
    return null;
}

async function runFallbackProvisionalExpiry(
    input: CanonLearningCycleWorkflowRunInput,
    payload: CanonLearningCycleWorkflowPayload,
    state: CanonLearningCycleWorkflowRuntimeState,
): Promise<string | null> {
    const res = await runRegisteredStepAction(
        AGENT_LEARNING_CYCLE_ACTION_NAMES.ProcessProvisionalExpiry,
        input.Provider,
        input.User,
        {
            DryRun: payload.DryRun,
            RunProvisionalExpiry: payload.RunProvisionalExpiry,
            GraphName: payload.GraphName,
        },
        input.AbortSignal,
    );
    payload.ExpiryCompleted = findOutputValue<boolean>(res.Params, 'ExpiryCompleted');
    payload.ExpiryBlocked = findOutputValue<boolean>(res.Params, 'ExpiryBlocked');
    payload.ExpiryPartialFailure = findOutputValue<boolean>(res.Params, 'ExpiryPartialFailure');
    payload.ExpiryExecuted = findOutputValue<boolean>(res.Params, 'ExpiryExecuted');
    payload.ExpirySkipped = findOutputValue<boolean>(res.Params, 'ExpirySkipped');
    payload.ExpiredProvisionalRaisedCount =
        findOutputValue<number>(res.Params, 'ExpiredProvisionalRaisedCount') ?? 0;
    payload.ExpiryErrorCount = findOutputValue<number>(res.Params, 'ExpiryErrorCount') ?? 0;
    if (!res.Success) {
        const msg = res.Message ?? 'Provisional expiry stage failed.';
        state.Step3ErrorMessage = state.Step3ErrorMessage ?? msg;
        return msg;
    }
    return null;
}

async function runFallbackFinalize(
    input: CanonLearningCycleWorkflowRunInput,
    payload: CanonLearningCycleWorkflowPayload,
    state: CanonLearningCycleWorkflowRuntimeState,
): Promise<string | null> {
    const res = await runRegisteredStepAction(
        AGENT_LEARNING_CYCLE_ACTION_NAMES.FinalizeLearningCycle,
        input.Provider,
        input.User,
        {
            TriggerSource: payload.TriggerSource,
            DryRun: payload.DryRun,
            RunMemoryConsolidation: payload.RunMemoryConsolidation,
            MemoryCompleted: payload.MemoryCompleted,
            MemoryPartialFailure: payload.MemoryPartialFailure,
            MemoryExecuted: payload.MemoryExecuted,
            MemorySkipped: payload.MemorySkipped,
            MemoryManagerRunID: payload.MemoryManagerRunID,
            RunAIReview: payload.RunAIReview,
            RunCounterfactualReplay: payload.RunCounterfactualReplay,
            RunProvisionalExpiry: payload.RunProvisionalExpiry,
            RunDreaming: payload.RunDreaming,
            DreamingCompleted: payload.DreamingCompleted,
            DreamingPartialFailure: payload.DreamingPartialFailure,
            DreamingExecuted: payload.DreamingExecuted,
            DreamingSkipped: payload.DreamingSkipped,
            LearningCycleID: payload.LearningCycleID,
            SamplesProcessed: payload.SamplesProcessed,
            ProposalsGenerated: payload.ProposalsGenerated,
            ProposalsFilteredOut: payload.ProposalsFilteredOut,
            DreamingCostUSD: payload.DreamingCostUSD,
            StoppedAtCostCap: payload.StoppedAtCostCap,
            ReviewCompleted: payload.ReviewCompleted,
            ReviewPartialFailure: payload.ReviewPartialFailure,
            ReviewExecuted: payload.ReviewExecuted,
            ReviewSkipped: payload.ReviewSkipped,
            ReviewCostUSD: payload.ReviewCostUSD,
            ReviewStoppedAtCostCap: payload.ReviewStoppedAtCostCap,
            ReviewedCount: payload.ReviewedCount,
            AutoPromotedCount: payload.AutoPromotedCount,
            AutoPromotionErrorCount: payload.AutoPromotionErrorCount,
            PendingHumanReviewCount: payload.PendingHumanReviewCount,
            AIReviewBacklogCount: payload.AIReviewBacklogCount,
            FailedReviewCount: payload.FailedReviewCount,
            AttemptCapBacklogCount: payload.AttemptCapBacklogCount,
            SkippedReviewCount: payload.SkippedReviewCount,
            NonGraphScopeCount: payload.NonGraphScopeCount,
            ReplayExecuted: payload.ReplayExecuted,
            ReplaySkipped: payload.ReplaySkipped,
            ReplayTrialsCount: payload.ReplayTrialsCount,
            ReplayWinDelta: payload.ReplayWinDelta,
            ExpiryCompleted: payload.ExpiryCompleted,
            ExpiryPartialFailure: payload.ExpiryPartialFailure,
            ExpiryExecuted: payload.ExpiryExecuted,
            ExpirySkipped: payload.ExpirySkipped,
            ExpiredProvisionalRaisedCount: payload.ExpiredProvisionalRaisedCount,
            ExpiryErrorCount: payload.ExpiryErrorCount,
        },
        input.AbortSignal,
    );
    payload.CycleFinalized = findOutputValue<boolean>(res.Params, 'CycleFinalized');
    payload.NeedsStewardReview = findOutputValue<boolean>(res.Params, 'NeedsStewardReview');
    payload.HasPartialErrors = findOutputValue<boolean>(res.Params, 'HasPartialErrors');
    payload.TotalAutoPromoted = findOutputValue<number>(res.Params, 'TotalAutoPromoted');
    payload.TotalPendingStewardReview = findOutputValue<number>(res.Params, 'TotalPendingStewardReview');
    payload.TotalExpiredProvisionalRaised = findOutputValue<number>(
        res.Params,
        'TotalExpiredProvisionalRaised',
    );
    payload.TotalCostUSD = findOutputValue<number>(res.Params, 'TotalCostUSD') ?? 0;
    payload.CycleSummary = findOutputValue<CanonLearningCycleStageSummary>(res.Params, 'CycleSummary');
    if (!res.Success) {
        const msg = res.Message ?? 'Failed to finalize learning cycle.';
        state.Step4ErrorMessage = msg;
        return msg;
    }
    return null;
}

async function runFallbackNotifyStewards(
    input: CanonLearningCycleWorkflowRunInput,
    payload: CanonLearningCycleWorkflowPayload,
): Promise<string | null> {
    const res = await runRegisteredStepAction(
        AGENT_LEARNING_CYCLE_ACTION_NAMES.NotifyStewardQueue,
        input.Provider,
        input.User,
        {
            TriggerSource: payload.TriggerSource,
            DryRun: payload.DryRun,
            LearningCycleID: payload.LearningCycleID,
            ProposalsGenerated: payload.ProposalsGenerated,
            ReviewedCount: payload.ReviewedCount,
            AutoPromotedCount: payload.AutoPromotedCount,
            AutoPromotionErrorCount: payload.AutoPromotionErrorCount,
            PendingHumanReviewCount: payload.PendingHumanReviewCount,
            ExpiredProvisionalRaisedCount: payload.ExpiredProvisionalRaisedCount,
            FailedReviewCount: payload.FailedReviewCount,
            AttemptCapBacklogCount: payload.AttemptCapBacklogCount,
            ExpiryErrorCount: payload.ExpiryErrorCount,
        },
        input.AbortSignal,
    );
    if (!res.Success) {
        return res.Message ?? 'Steward notification hook failed.';
    }
    payload.StewardNotified = findOutputValue<boolean>(res.Params, 'StewardNotified');
    payload.NotificationSummary = findOutputValue<CanonLearningCycleStewardNotificationOutcome>(
        res.Params,
        'NotificationSummary',
    );
    return null;
}

function failFallback(
    code: CanonLearningCycleWorkflowErrorCode,
    errorMessage: string,
    payload: CanonLearningCycleWorkflowPayload,
    state: CanonLearningCycleWorkflowRuntimeState,
): CanonLearningCycleWorkflowRunResult {
    const errors: string[] = [...(state.FinalOutcome?.Errors ?? [])];
    PushUniqueWorkflowError(errors, state.Step0ErrorMessage);
    PushUniqueWorkflowError(errors, state.Step1ErrorMessage);
    PushUniqueWorkflowError(errors, state.Step2ErrorMessage);
    PushUniqueWorkflowError(errors, state.Step3ErrorMessage);
    PushUniqueWorkflowError(errors, state.Step4ErrorMessage);
    PushUniqueWorkflowError(errors, state.Step5ErrorMessage);
    PushUniqueWorkflowError(errors, errorMessage);
    return {
        Success: false,
        ExecutedViaWorkflow: false,
        ErrorCode: code,
        ErrorMessage: errorMessage,
        Payload: payload,
        FinalOutcome: state.FinalOutcome,
        StewardNotificationOutcome: state.StewardNotificationOutcome ?? payload.NotificationSummary,
        DreamingResult: state.DreamingResult,
        ReviewBatchResult: state.ReviewBatchResult,
        ReplayVerificationResult: state.ReplayVerificationResult,
        ExpiryBatchResult: state.ExpiryBatchResult,
        CumulativeSpentUSD: state.CumulativeSpentUSD ?? 0,
        StoppedForUnknownCost: state.StoppedForUnknownCost === true,
        Errors: errors,
    };
}
