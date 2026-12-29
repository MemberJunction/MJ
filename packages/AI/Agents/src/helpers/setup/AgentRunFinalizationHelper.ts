/**
 * @fileoverview Collaborator owned by {@link AgentRunSetupHelper} encapsulating run
 * finalization (`FinalizeAgentRun`), failure & cancellation result creation, prompt-run
 * save draining, and watchdog untracking (`ReleaseFinishedRun`).
 *
 * @module @memberjunction/ai-agents
 */

import {
    SanitizeUntrustedResponseForm,
    StampResponseFormAgentRequestId,
    ToAgentRunFinalStep,
    type BaseAgentNextStep,
    type ExecuteAgentResult,
    type GovernedRunArtifactSummary,
    type MJAIAgentRunEntityExtended,
} from '@memberjunction/ai-core-plus';
import { LogError, type UserInfo } from '@memberjunction/core';
import { AgentRunWatchdog } from '../../agent-run-watchdog';
import { AttachCanonContextBudgetStatsToRunData } from '../../canon/CanonContextConfig';
import { CanonContextResolver } from '../../canon/CanonContextResolver';
import { GovernedArtifactService, MergeTouchedArtifactSummary } from '../../GovernedArtifactService';
import { AttachTaintProvenanceToRunData } from '../../memory-manager-hardening';
import type { AgentRunContext } from '../AgentRunContext';
import { EvaluateContextPayloadGuardrail } from '../limits/PayloadGuardrailHelper';
import { DrainQueuedCommands } from '../actions/NativeStepToolAnswer';
import { SanitizeActionableCommandsWithPlugins } from '../../actionable-commands/base-actionable-command-server-handler';
import { LoadRequestBindingCommandHandler } from '../../actionable-commands/request-binding-command-handler';
import type { RunLateJudgeScope } from '../base-agent-types';
import { AgentPayloadHelper } from '../payload/AgentPayloadHelper';

/**
 * Collaborator handling terminal run persistence, failure/cancelled results, and artifact summaries.
 */
export class AgentRunFinalizationHelper {
    public async FlushPromptRunnerSaves(ctx: AgentRunContext): Promise<void> {
        const runner = ctx.PromptRunner as
            | {
                  FlushPendingSaves?: () => Promise<void>;
                  WaitForPendingPromptRunSaves?: () => Promise<void>;
              }
            | undefined;
        if (typeof runner?.FlushPendingSaves === 'function') {
            await runner.FlushPendingSaves();
        } else if (typeof runner?.WaitForPendingPromptRunSaves === 'function') {
            await runner.WaitForPendingPromptRunSaves();
        }
    }

    /**
     * Captures the terminal fields of `run` into a closure that re-applies them inside
     * `BaseEntitySaveQueue.Update` — after any in-flight INSERT's `finalizeSave` reload — so a fast
     * run that finishes while its initial INSERT is still in flight can never revert to `'Running'`.
     */
    private captureTerminalRunSnapshot(
        run: MJAIAgentRunEntityExtended,
        opts?: { isServerCancellation?: boolean }
    ): (target: MJAIAgentRunEntityExtended) => void {
        const snapshot = {
            Status: run.Status,
            Success: run.Success,
            CompletedAt: run.CompletedAt,
            FinalStep: run.FinalStep,
            Message: run.Message,
            FinalPayload: run.FinalPayload,
            ErrorMessage: run.ErrorMessage,
            CancellationReason: run.CancellationReason,
            PlanMode: run.PlanMode,
            TotalPromptIterations: run.TotalPromptIterations,
            Data: run.Data,
            TotalTokensUsed: run.TotalTokensUsed,
            TotalPromptTokensUsed: run.TotalPromptTokensUsed,
            TotalCompletionTokensUsed: run.TotalCompletionTokensUsed,
            TotalCacheReadTokensUsed: run.TotalCacheReadTokensUsed,
            TotalCacheWriteTokensUsed: run.TotalCacheWriteTokensUsed,
            TotalThinkingTokensUsed: run.TotalThinkingTokensUsed,
            TotalCost: run.TotalCost,
        };
        const isServerCancellation = opts?.isServerCancellation === true;
        return (target: MJAIAgentRunEntityExtended) => {
            target.Status = snapshot.Status;
            target.Success = snapshot.Success;
            target.CompletedAt = snapshot.CompletedAt;
            target.FinalStep = snapshot.FinalStep;
            target.Message = snapshot.Message;
            target.FinalPayload = snapshot.FinalPayload;
            target.ErrorMessage = snapshot.ErrorMessage;
            target.CancellationReason = snapshot.CancellationReason;
            target.PlanMode = snapshot.PlanMode;
            target.TotalPromptIterations = snapshot.TotalPromptIterations;
            target.Data = snapshot.Data;
            target.TotalTokensUsed = snapshot.TotalTokensUsed;
            target.TotalPromptTokensUsed = snapshot.TotalPromptTokensUsed;
            target.TotalCompletionTokensUsed = snapshot.TotalCompletionTokensUsed;
            target.TotalCacheReadTokensUsed = snapshot.TotalCacheReadTokensUsed;
            target.TotalCacheWriteTokensUsed = snapshot.TotalCacheWriteTokensUsed;
            target.TotalThinkingTokensUsed = snapshot.TotalThinkingTokensUsed;
            target.TotalCost = snapshot.TotalCost;
            if (isServerCancellation && typeof target.MarkServerCancellation === 'function') {
                target.MarkServerCancellation();
            }
        };
    }

    /**
     * Records child totals onto the shared persistence tree, then either:
     * - **Child run (`!ctx.OwnsTreePersistence`):** queues the final `AIAgentRun` UPDATE and hands
     *   its step + prompt-run flushers to the root coordinator, returning immediately (0 ms DB
     *   wait). The root run drains the entire tree in parallel before returning to the caller.
     * - **Root run (`ctx.OwnsTreePersistence`):** runs the final `AIAgentRun` UPDATE in parallel
     *   with all step, prompt-run, and descendant flushes, waiting once for the full tree to commit.
     */
    private async persistFinalRunAndFlush(
        ctx: AgentRunContext,
        run: MJAIAgentRunEntityExtended,
        scope: RunLateJudgeScope | null,
        opts?: { isServerCancellation?: boolean }
    ): Promise<{ Saved: boolean; StepFailures: number }> {
        ctx.RunFinalized = true;

        const parentRunId = ctx.ExecuteParams?.parentRun?.ID;
        if (parentRunId && ctx.TreePersistence && run.ID) {
            ctx.TreePersistence.RecordChildRunTotals(parentRunId, run.ID, {
                TotalTokens: run.TotalTokensUsed ?? 0,
                PromptTokens: run.TotalPromptTokensUsed ?? 0,
                CompletionTokens: run.TotalCompletionTokensUsed ?? 0,
                CacheReadTokens: run.TotalCacheReadTokensUsed ?? 0,
                CacheWriteTokens: run.TotalCacheWriteTokensUsed ?? 0,
                ThinkingTokens: run.TotalThinkingTokensUsed ?? null,
                TotalCost: run.TotalCost ?? 0,
            });
        }

        const applySnapshot = this.captureTerminalRunSnapshot(run, opts);

        // Child run inside an active parent tree: enqueue and return immediately for ordinary
        // completions, EXCEPT for AwaitingFeedback pauses where durable pause/checkpoint persistence
        // must settle and be verified BEFORE publishing `success: true`.
        if (ctx.TreePersistence && !ctx.OwnsTreePersistence) {
            ctx.TreePersistence.RegisterStepFlusher(() => ctx.StepSaveQueue.Flush());
            ctx.TreePersistence.RegisterPromptFlusher(() => ctx.Hooks.FlushPromptRunnerSaves());
            if (run.Status === 'AwaitingFeedback') {
                if (typeof ctx.TreePersistence.SaveRunUpdateConfirmed === 'function') {
                    const confirmPromise = ctx.TreePersistence.SaveRunUpdateConfirmed(run, applySnapshot);
                    if (scope) {
                        scope.LoopExited = true;
                        scope.ActiveFinalSavePromise = confirmPromise.then(() => undefined);
                    }
                    const saved = await confirmPromise;
                    return { Saved: saved, StepFailures: 0 };
                }
                const updatePromise = ctx.TreePersistence.QueueRunUpdate(run, applySnapshot);
                if (scope) {
                    scope.LoopExited = true;
                    scope.ActiveFinalSavePromise = updatePromise;
                }
                try {
                    await updatePromise;
                    return { Saved: run.LatestResult?.Success !== false, StepFailures: 0 };
                } catch {
                    return { Saved: false, StepFailures: 0 };
                }
            }
            const updatePromise = ctx.TreePersistence.QueueRunUpdate(run, applySnapshot);
            if (scope) {
                scope.LoopExited = true;
                scope.ActiveFinalSavePromise = updatePromise;
            }
            return { Saved: true, StepFailures: 0 };
        }

        // Synchronous-insert root/standalone run (RunInsertQueued is only ever set on child runs,
        // which return above): overlap the run's final Save() with step, prompt-run, and descendant tree flushes.
        const [stepResult, , treeResult, savedDirect] = await Promise.all([
            ctx.StepSaveQueue.Flush(),
            ctx.Hooks.FlushPromptRunnerSaves(),
            ctx.TreePersistence
                ? ctx.TreePersistence.FlushAll()
                : Promise.resolve({ StepFailures: 0, RunFailures: 0, Rejections: 0 }),
            ctx.Hooks.TrackScopeFinalSave(scope, () => run.Save({ SaveReturnMode: 'datestamps_only' })),
        ]);
        const stepFailures = (stepResult?.failures ?? 0) + treeResult.StepFailures;
        let saved = Boolean(savedDirect) && treeResult.RunFailures === 0;
        if (stepFailures > 0) {
            const note = `${stepFailures} step record save(s) failed during this run; see logs for details.`;
            run.ErrorMessage = run.ErrorMessage ? `${run.ErrorMessage}\n${note}` : note;
            saved = (await run.Save({ SaveReturnMode: 'datestamps_only' })) && saved;
        }
        return { Saved: saved, StepFailures: stepFailures };
    }

    public async CreateFailureResult(
        ctx: AgentRunContext,
        errorMessage: string,
        _contextUser?: UserInfo
    ): Promise<ExecuteAgentResult> {
        if (ctx.AgentRun) {
            ctx.AgentRun.Status = 'Failed';
            ctx.AgentRun.CompletedAt = new Date();
            ctx.AgentRun.Success = false;
            ctx.AgentRun.ErrorMessage = errorMessage;

            if (ctx.TaintedSources.length > 0) {
                ctx.AgentRun.Data = AttachTaintProvenanceToRunData(ctx.AgentRun.Data, ctx.TaintedSources);
            }
            if (ctx.CanonContext?.BudgetStats) {
                ctx.AgentRun.Data = AttachCanonContextBudgetStatsToRunData(ctx.AgentRun.Data, ctx.CanonContext.BudgetStats);
            }
            const { Scope: scope, ReconciledBeforeSave: reconciledBeforeSave } =
                ctx.Hooks.PrepareRunForFinalSave(ctx.AgentRun);
            const { Saved: ok } = await this.persistFinalRunAndFlush(ctx, ctx.AgentRun, scope);
            ctx.Hooks.MarkPreSaveFastJudgeIdsPersisted(scope, reconciledBeforeSave, ok);
            this.ReleaseFinishedRun(ctx, ok);
        } else {
            await Promise.all([
                ctx.StepSaveQueue.Flush(),
                ctx.Hooks.FlushPromptRunnerSaves(),
            ]);
        }

        return {
            success: false,
            ...(!ctx.AgentRun ? { errorMessage } : {}),
            taintedSources: ctx.TaintedSources.length > 0 ? [...ctx.TaintedSources] : undefined,
            agentRun: ctx.AgentRun!,
            ...(ctx.TreeBudget?.breachDiagnostic ? { limitExceeded: ctx.TreeBudget.breachDiagnostic } : {}),
        };
    }

    public async CreateCancelledResult(
        ctx: AgentRunContext,
        message: string,
        contextUser?: UserInfo
    ): Promise<ExecuteAgentResult> {
        if (
            ctx.TreeBudget?.breachDiagnostic &&
            (ctx.Hooks.HasExplicitWorkflowBudgetCaps(ctx.ExecuteParams) ||
                ctx.TreeBudget.breachDiagnostic.Dimension === 'PayloadBytes')
        ) {
            return ctx.Hooks.CreateFailureResult(ctx.TreeBudget.breachDiagnostic.Reason, contextUser);
        }
        const abortReason = ctx.RunAbortController?.signal.reason;
        if (AgentRunWatchdog.IsForceFailedAbortReason(typeof abortReason === 'string' ? abortReason : null)) {
            return ctx.Hooks.CreateFailureResult(abortReason, contextUser);
        }
        if (ctx.AgentRun) {
            ctx.AgentRun.Status = 'Cancelled';
            ctx.AgentRun.CompletedAt = new Date();
            ctx.AgentRun.Success = false;
            ctx.AgentRun.ErrorMessage = message;
            const signalReason = ctx.RunAbortController?.signal.reason;
            ctx.AgentRun.CancellationReason = AgentRunFinalizationHelper.CancellationReasonForAbort(
                typeof signalReason === 'string' ? signalReason : message,
                ctx.AgentTimeoutAbortReason,
                ctx.AgentInactivityAbortReason
            );

            if (!ctx.AgentRun.FinalPayload) {
                const lastPayload = AgentPayloadHelper.LastStepPayload(ctx.AgentRun.Steps);
                if (lastPayload) {
                    ctx.AgentRun.FinalPayload = lastPayload;
                }
            }

            if (ctx.TaintedSources.length > 0) {
                ctx.AgentRun.Data = AttachTaintProvenanceToRunData(ctx.AgentRun.Data, ctx.TaintedSources);
            }
            if (ctx.CanonContext?.BudgetStats) {
                ctx.AgentRun.Data = AttachCanonContextBudgetStatsToRunData(ctx.AgentRun.Data, ctx.CanonContext.BudgetStats);
            }
            const { Scope: scope, ReconciledBeforeSave: reconciledBeforeSave } =
                ctx.Hooks.PrepareRunForFinalSave(ctx.AgentRun);

            if (typeof ctx.AgentRun.MarkServerCancellation === 'function') {
                ctx.AgentRun.MarkServerCancellation();
            }
            const { Saved: ok } = await this.persistFinalRunAndFlush(ctx, ctx.AgentRun, scope, {
                isServerCancellation: true,
            });
            ctx.Hooks.MarkPreSaveFastJudgeIdsPersisted(scope, reconciledBeforeSave, ok);
            this.ReleaseFinishedRun(ctx, ok);
        } else {
            await Promise.all([
                ctx.StepSaveQueue.Flush(),
                ctx.Hooks.FlushPromptRunnerSaves(),
            ]);
        }

        return {
            success: false,
            taintedSources: ctx.TaintedSources.length > 0 ? [...ctx.TaintedSources] : undefined,
            agentRun: ctx.AgentRun!,
            ...(ctx.TreeBudget?.breachDiagnostic ? { limitExceeded: ctx.TreeBudget.breachDiagnostic } : {}),
        };
    }

    public static CancellationReasonForAbort(
        reason: string | null | undefined,
        timeoutAbortReason: string,
        inactivityAbortReason?: string
    ): NonNullable<MJAIAgentRunEntityExtended['CancellationReason']> {
        if (reason === AgentRunWatchdog.UserCancelAbortReason) {
            return 'User Request';
        }
        if (
            reason &&
            (reason.startsWith(timeoutAbortReason) ||
                (inactivityAbortReason && reason.startsWith(inactivityAbortReason)))
        ) {
            return 'Timeout';
        }
        return 'System';
    }

    public ReleaseFinishedRun(ctx: AgentRunContext, saved: boolean): void {
        if (saved && ctx.AgentRun?.ID && ctx.AgentRun.Status !== 'Running') {
            AgentRunWatchdog.Instance.Untrack(ctx.AgentRun.ID);
        }
    }

    public async FinalizeAgentRun<P>(
        ctx: AgentRunContext,
        finalStep: BaseAgentNextStep,
        payload?: P,
        _contextUser?: UserInfo
    ): Promise<ExecuteAgentResult<P>> {
        const isRootAgent = ctx.Depth === 0;
        let resolvedPayload = (
            payload && isRootAgent ? ctx.Hooks.ResolveMediaPlaceholdersInPayload(payload) : payload
        ) as P | undefined;
        if (resolvedPayload !== undefined && ctx.ExecuteParams) {
            const finalPayloadGuard = EvaluateContextPayloadGuardrail(ctx, ctx.ExecuteParams, resolvedPayload);
            if (finalPayloadGuard.Exceeded) {
                const reason = finalPayloadGuard.Reason ?? 'Maximum payload size limit exceeded';
                resolvedPayload = undefined;
                finalStep = { ...finalStep, step: 'Failed', terminate: true, message: reason, errorMessage: reason };
            }
        }

        LoadRequestBindingCommandHandler();
        const mergedCommands = DrainQueuedCommands(ctx, finalStep);
        const sanitizedActionableCommands = await SanitizeActionableCommandsWithPlugins(
            mergedCommands.ActionableCommands,
            {
                Agent: ctx.ExecuteParams?.agent ?? null,
                ContextUser: _contextUser ?? ctx.ExecuteParams?.contextUser,
                RunData: ctx.ExecuteParams?.data,
            }
        );
        const resolvedActionableCommands = (
            sanitizedActionableCommands && isRootAgent
                ? ctx.Hooks.ResolveMediaPlaceholdersInPayload(sanitizedActionableCommands)
                : sanitizedActionableCommands
        ) as BaseAgentNextStep['actionableCommands'];

        if (ctx.AgentRun) {
            const parkedOnWorkflow =
                !!ctx.AwaitingWorkflowTaskID && (finalStep.step === 'Success' || finalStep.step === 'Chat');
            if (!parkedOnWorkflow) {
                ctx.AgentRun.CompletedAt = new Date();
            }
            ctx.AgentRun.Success = finalStep.step === 'Success' || finalStep.step === 'Chat';
            if (!ctx.AgentRun.Success) {
                const errorText = finalStep.errorMessage || finalStep.message;
                if (errorText) {
                    ctx.AgentRun.ErrorMessage =
                        (ctx.AgentRun.ErrorMessage ? ctx.AgentRun.ErrorMessage + '\n\n' : '') + errorText;
                }
            }
            if (!ctx.AgentRun.Success) {
                ctx.AgentRun.Status = 'Failed';
            } else if (parkedOnWorkflow) {
                ctx.AgentRun.Status = 'Paused';
            } else if (finalStep.step === 'Chat') {
                ctx.AgentRun.Status = 'AwaitingFeedback';
            } else {
                ctx.AgentRun.Status = 'Completed';
            }

            const finalPayloadJson = resolvedPayload ? JSON.stringify(resolvedPayload) : null;
            ctx.AgentRun.FinalStep = ToAgentRunFinalStep(finalStep.step);
            ctx.AgentRun.Message = finalStep.message ?? null;

            ctx.AgentRun.FinalPayloadObject = resolvedPayload;
            ctx.AgentRun.FinalPayload = finalPayloadJson;
            if (ctx.TaintedSources.length > 0) {
                ctx.AgentRun.Data = AttachTaintProvenanceToRunData(ctx.AgentRun.Data, ctx.TaintedSources);
            }
            if (ctx.CanonContext?.BudgetStats) {
                ctx.AgentRun.Data = AttachCanonContextBudgetStatsToRunData(ctx.AgentRun.Data, ctx.CanonContext.BudgetStats);
            }

            const { Scope: scope, ReconciledBeforeSave: reconciledBeforeSave } =
                ctx.Hooks.PrepareRunForFinalSave(ctx.AgentRun);

            const { Saved: ok } = await this.persistFinalRunAndFlush(ctx, ctx.AgentRun, scope);
            ctx.Hooks.MarkPreSaveFastJudgeIdsPersisted(scope, reconciledBeforeSave, ok);
            this.ReleaseFinishedRun(ctx, ok);
            if (!ok) {
                LogError(`Failed to finalize agent run ${ctx.AgentRun.ID}`);
                if (ctx.AgentRun.Status === 'AwaitingFeedback') {
                    ctx.AgentRun.Status = 'Failed';
                    ctx.AgentRun.Success = false;
                    ctx.AgentRun.ErrorMessage =
                        (ctx.AgentRun.ErrorMessage ? ctx.AgentRun.ErrorMessage + '\n\n' : '') +
                        'Failed to persist AwaitingFeedback run state and checkpoint metadata.';
                    // Attempt to durably record the Failed transition so the run is not left stale in DB.
                    try {
                        const failedSaved = await ctx.AgentRun.Save({ SaveReturnMode: 'datestamps_only' });
                        if (!failedSaved) {
                            LogError(`Failed to persist fallback Failed status for agent run ${ctx.AgentRun.ID}`);
                        }
                    } catch (saveFailErr) {
                        LogError(
                            `Exception persisting fallback Failed status for agent run ${ctx.AgentRun.ID}: ${saveFailErr instanceof Error ? saveFailErr.message : String(saveFailErr)}`,
                        );
                    }
                }
            } else {
                ctx.Hooks.CachePriorTurnToolResults();
            }

            // D11 / D13 / Finding 558: persist 'Cited' context items when CanonContextResolver ran and response cited concepts or structural nodes.
            if (
                ctx.CanonContext &&
                (ctx.CanonContext.Concepts.length > 0 || (ctx.CanonContext.StructuralNodes?.length ?? 0) > 0) &&
                finalStep.message &&
                (_contextUser || ctx.ExecuteParams?.contextUser)
            ) {
                const citationUser = _contextUser ?? ctx.ExecuteParams!.contextUser;
                try {
                    await new CanonContextResolver().RecordCitedContextItems({
                        ResponseText: finalStep.message,
                        InjectedConcepts: ctx.CanonContext.Concepts,
                        InjectedStructuralNodes: ctx.CanonContext.StructuralNodes,
                        AgentRunID: ctx.AgentRun.ID,
                        AgentSessionID: ctx.AgentRun.AgentSessionID ?? null,
                        ConversationDetailID: ctx.AgentRun.ConversationDetailID ?? null,
                        CitationSource: 'Agent Response',
                        ContextUser: citationUser,
                        Provider: ctx.ExecuteParams?.provider ?? ctx.ActiveProvider,
                    });
                } catch (citationErr) {
                    LogError(
                        `CanonContextResolver citation recording error for agent run ${ctx.AgentRun.ID} (contained): ` +
                            `${citationErr instanceof Error ? citationErr.message : String(citationErr)}`
                    );
                }
            }

            ctx.Hooks.StartPostTurnCompaction();

            ctx.ActionSpilloverManager.Clear();
            if (ctx.ExecuteParams) {
                try {
                    await ctx.Hooks.RunPostRunCompaction(ctx.ExecuteParams, ctx.AgentRun);
                } catch (compactionError) {
                    LogError(
                        `Post-run compaction error for agent run ${ctx.AgentRun.ID} (contained): ` +
                            `${compactionError instanceof Error ? compactionError.message : String(compactionError)}`
                    );
                }
            }
        } else {
            await Promise.all([
                ctx.StepSaveQueue.Flush(),
                ctx.Hooks.FlushPromptRunnerSaves(),
            ]);
        }

        if (finalStep.promoteMediaOutputs && finalStep.promoteMediaOutputs.length > 0) {
            ctx.Hooks.PromoteMediaOutputs(finalStep.promoteMediaOutputs);
        }

        let resolvedArtifactDirective = finalStep.artifactDirective ?? ctx.LastSubAgentArtifactDirective;
        if (resolvedArtifactDirective?.targetArtifactId) {
            const resolvedUuid = ctx.ArtifactToolManager.ResolveArtifactUuid(
                resolvedArtifactDirective.targetArtifactId
            );
            if (resolvedUuid) {
                resolvedArtifactDirective = {
                    ...resolvedArtifactDirective,
                    targetArtifactId: resolvedUuid,
                };
            }
        }

        const resolvedPayloadArtifactTypeID =
            finalStep.payloadArtifactTypeID ?? ctx.LastSubAgentPayloadArtifactTypeID;

        const touchedMap = new Map<string, GovernedRunArtifactSummary>();
        for (const item of ctx.ArtifactToolManager.GetTouchedArtifacts()) {
            const key = item.ArtifactID.trim().toLowerCase();
            touchedMap.set(key, MergeTouchedArtifactSummary(touchedMap.get(key), item));
        }
        for (const item of GovernedArtifactService.Instance.ConsumeTouchedArtifacts(ctx.AgentRun?.ID)) {
            const key = item.ArtifactID.trim().toLowerCase();
            touchedMap.set(key, MergeTouchedArtifactSummary(touchedMap.get(key), item));
        }
        const touchedArtifacts = touchedMap.size > 0 ? Array.from(touchedMap.values()) : undefined;

        const sanitizedResponseForm = SanitizeUntrustedResponseForm(finalStep.responseForm);
        const lastRunStep = ctx.AgentRun?.Steps?.[ctx.AgentRun.Steps.length - 1];
        const isPlanPause =
            String(ctx.AgentRun?.FinalStep ?? '') === 'Plan' ||
            String(finalStep.step) === 'Plan' ||
            lastRunStep?.StepType === 'Plan';
        const shouldStampApprovalId =
            Boolean(sanitizedResponseForm) &&
            Boolean(ctx.FeedbackRequestId) &&
            !isPlanPause &&
            (sanitizedResponseForm!.variant === 'approval' ||
                ctx.FeedbackCoordinator?.DetectRequestTypeName?.(sanitizedResponseForm!) === 'Approval');
        const resolvedResponseForm =
            shouldStampApprovalId && ctx.FeedbackRequestId
                ? StampResponseFormAgentRequestId(sanitizedResponseForm, ctx.FeedbackRequestId)
                : sanitizedResponseForm;

        const finalSuccess =
            (finalStep.step === 'Success' || finalStep.step === 'Chat') &&
            ctx.AgentRun?.Status !== 'Failed' &&
            ctx.AgentRun?.Success !== false;

        return {
            success: finalSuccess,
            payload: resolvedPayload,
            agentRun: ctx.AgentRun!,
            payloadArtifactTypeID: resolvedPayloadArtifactTypeID,
            responseForm: resolvedResponseForm,
            actionableCommands: resolvedActionableCommands,
            automaticCommands: mergedCommands.AutomaticCommands,
            artifactDirective: resolvedArtifactDirective,
            memoryContext:
                ctx.InjectedMemory.notes.length > 0 || ctx.InjectedMemory.examples.length > 0
                    ? ctx.InjectedMemory
                    : undefined,
            mediaOutputs: ctx.MediaOutputs.length > 0 ? [...ctx.MediaOutputs] : undefined,
            fileOutputs: ctx.FileOutputs.length > 0 ? [...ctx.FileOutputs] : undefined,
            feedbackRequestId: ctx.FeedbackRequestId || undefined,
            taintedSources: ctx.TaintedSources.length > 0 ? [...ctx.TaintedSources] : undefined,
            handoff: ctx.HandoffResult || undefined,
            resolvedStorageAccountId: ctx.ResolvedStorageAccountId || undefined,
            limitsSnapshot: ctx.AgentRun?.LimitsDiagnosticsSnapshot ?? undefined,
            ...(touchedArtifacts ? { touchedArtifacts } : {}),
            ...(ctx.TreeBudget?.breachDiagnostic ? { limitExceeded: ctx.TreeBudget.breachDiagnostic } : {}),
        };
    }

    /**
     * Marks an early-exiting run as Failed and persists it directly once its initial INSERT finishes.
     *
     * Direct `Save()` is intentional here: no updates are queued for this run yet, and
     * `QueueRunUpdate` would defer the terminal failure status to `FlushAll()`, which may
     * not run if a child aborts early.
     */
    public async PersistEarlyRunFailure(
        ctx: AgentRunContext,
        errorMessage: string,
        useDatestampsOnly: boolean = false
    ): Promise<boolean> {
        if (!ctx.AgentRun) {
            return false;
        }
        ctx.RunFinalized = true;
        if (ctx.RunInsertQueued && ctx.TreePersistence && ctx.AgentRun.ID) {
            await ctx.TreePersistence.WaitForRunInsert(ctx.AgentRun.ID);
        }
        ctx.AgentRun.Status = 'Failed';
        ctx.AgentRun.ErrorMessage = errorMessage;
        return useDatestampsOnly
            ? ctx.AgentRun.Save({ SaveReturnMode: 'datestamps_only' })
            : ctx.AgentRun.Save();
    }

    /**
     * Releases active-tree persistence registration at run cleanup: the owning root flushes any
     * straggling queued writes (e.g. an unexpected early throw before `FinalizeAgentRun`) and
     * disposes the tree; child runs only unregister their own ID so the root's final flush still
     * drains their queued writes.
     */
    public async ReleaseTreePersistence(ctx: AgentRunContext): Promise<void> {
        if (!ctx.TreePersistence) {
            return;
        }
        if (ctx.OwnsTreePersistence) {
            try {
                await ctx.TreePersistence.FlushAll();
            } catch (flushErr) {
                ctx.Hooks.LogError(flushErr instanceof Error ? flushErr : String(flushErr), {
                    category: 'AgentPersistenceFlush',
                });
            } finally {
                ctx.TreePersistence.Dispose();
            }
        } else {
            ctx.TreePersistence.UnregisterRun(ctx.AgentRun?.ID);
        }
        ctx.TreePersistence = null;
        ctx.OwnsTreePersistence = false;
        ctx.RunInsertQueued = false;
    }
}
