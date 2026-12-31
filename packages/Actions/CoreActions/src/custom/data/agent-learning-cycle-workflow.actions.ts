/**
 * @fileoverview First-class MJ Flow workflow step actions and orchestrator entrypoint for
 * **Catalog Item C2: Agent Learning Canon Cycle** (`AgentLearning.CycleWorkflow` ->
 * `'Agent Learning: Canon Cycle Workflow'`).
 *
 * Every code step is an overrideable `@RegisterClass(BaseAction, ...)` subclass exposing clean
 * `protected` PascalCase hooks so deployments can customize a single stage at priority 2 without
 * replacing the entire Flow graph, while keeping ALL compiled safety invariants intact:
 * - Caller create permissions (`MJ: AI Agent Learning Cycles`, `MJ: AI Agent Learning Cycle Proposals`)
 * - Cross-user `UserID` / `RequestForUserID` Owner/Administrator gate
 * - Per-graph `Use` (`Execute`) and `Approve` permission gates (typed {@link CanonGovernanceError})
 * - D33 proposer/falsifier & independent `'Canon Proposal Reviewer'` model separation
 * - D41 / A50 blind-sample redaction & zero candidate/note/secret leakage into logs/runs (H1)
 * - End-to-end `DryRun` write-suppression enforced via both parameter and scope frame (H2)
 * - Cooperative `AbortSignal` cancellation checked at every stage entry and forwarded down (M1)
 * - Prior-stage hard-block and Decision A64 enforcement even inside custom Flows (M3)
 *
 * @module @memberjunction/core-actions
 */

import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import {
    AGENT_LEARNING_CYCLE_ACTION_NAMES,
    CanonDreamingCycleService,
    CanonGovernanceError,
    DefaultCanonLearningCycleWorkflowRunner,
    DreamingCycleExecutionError,
    GetActiveCanonLearningCycleWorkflowScope,
    GetProviderScopedAIEngine,
    IsAgentMemoryEligible,
    LearningPromptExecutionError,
    ResetFailedCanonProposalReview,
    ResolveCanonContextConfig,
    RunCanonProposalReplayVerification,
    RunCanonProposalReviewBatch,
    ValidateProposalEligibleForReplay,
    type CanonDreamingSkippedCode,
    type CanonLearningCycleStageSummary,
    type CanonLearningCycleStewardNotificationContext,
    type CanonLearningCycleStewardNotificationOutcome,
    type CanonLearningCycleStewardReason,
    type CanonLearningCycleTriggerSource,
    type CanonLearningCycleWorkflowErrorCode,
    type CanonLearningCycleWorkflowFinalOutcome,
    type CanonLearningCycleWorkflowRunInput,
    type CanonLearningCycleWorkflowRunResult,
    type CanonLearningCycleWorkflowRunner,
    type CanonLearningCycleWorkflowScopeFrame,
    type RunCanonProposalReplayVerificationParams,
    type RunCanonProposalReplayVerificationResult,
    type RunCanonProposalReviewBatchParams,
    type RunCanonProposalReviewBatchResult,
    type RunDreamingCycleInput,
    type RunDreamingCycleResult,
} from '@memberjunction/ai-agents';
import type { MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';
import {
    AgentExecutionContext,
    LogError,
    LogStatus,
    RunView,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import type { MJAIAgentLearningCycleEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, RegisterClass, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    CheckCrossUserScopeAuthorization,
    CheckLearningCycleAuthorization,
    CombineAbortSignals,
    LEARNING_CYCLES_ENTITY,
    LogAndSanitizeStepError,
    MapGovernanceErrorToWorkflowCode,
    ParseStrictOptionalNumber,
    ResolveAuthorizedGraphsForCaller,
    ResolveTargetAgentId,
    SanitizeStewardNotificationOutcome,
} from './canon-learning-auth.helpers';
import {
    GetGraphActionBoolean,
    GetGraphActionNumber,
    GetGraphActionParam,
    GetGraphActionString,
    SetGraphActionOutput,
} from './graph-action-params';

// ── Shared Parameter & Scope Helpers ────────────────────────────────────────────────────────

function resolveMatchingWorkflowScope(user: UserInfo): CanonLearningCycleWorkflowScopeFrame | null {
    // Opus R4-L16: AsyncLocalStorage already isolates concurrent workflow invocations. Preserve the
    // active scope whenever the calling principal matches, even when invoked inside a custom Flow's
    // sub-agent step, so DryRun, AuthorizedTargets, and shared USD budgets are never dropped.
    const activeScope = GetActiveCanonLearningCycleWorkflowScope();
    if (!activeScope || !UUIDsEqual(activeScope.UserID, user.ID)) {
        return null;
    }
    return activeScope;
}

function mergeAuthorizedGraphIds(
    scope: CanonLearningCycleWorkflowScopeFrame | null,
    graphIds: readonly string[],
): void {
    if (!scope || graphIds.length === 0) {
        return;
    }
    const existing = scope.State.AuthorizedGraphIDs ?? [];
    const seen = new UUIDSet(existing);
    const merged = [...existing];
    for (const id of graphIds) {
        if (!seen.Has(id)) {
            seen.Add(id);
            merged.push(id);
        }
    }
    scope.State.AuthorizedGraphIDs = merged;
}

function hasExplicitParam(params: RunActionParams, name: string): boolean {
    const raw = GetGraphActionParam(params, name);
    if (raw === undefined || raw === null) {
        return false;
    }
    if (typeof raw === 'string') {
        return raw.trim().length > 0;
    }
    return true;
}

function getOptionalFiniteNumber(params: RunActionParams, name: string): number | undefined {
    if (!hasExplicitParam(params, name)) {
        return undefined;
    }
    const val = GetGraphActionNumber(params, name, NaN);
    return Number.isFinite(val) ? val : undefined;
}

function getOptionalBoolean(params: RunActionParams, name: string): boolean | undefined {
    if (!hasExplicitParam(params, name)) {
        return undefined;
    }
    return GetGraphActionBoolean(params, name, false);
}

function resolveActionContext(
    params: RunActionParams,
    actionLabel: string,
): { readonly User: UserInfo; readonly Provider: IMetadataProvider } | { readonly ErrorResult: ActionResultSimple } {
    const user = params.ContextUser;
    const activeScope = user ? resolveMatchingWorkflowScope(user) : null;
    const provider = params.Provider ?? activeScope?.Provider ?? user?.OwningProvider;
    if (!user || !provider) {
        return {
            ErrorResult: {
                Success: false,
                ResultCode: 'MISSING_CONTEXT',
                Message: `${actionLabel} requires an authenticated ContextUser with an OwningProvider.`,
            },
        };
    }
    return { User: user, Provider: provider };
}

function normalizeTriggerSource(raw: string | undefined): CanonLearningCycleTriggerSource {
    return raw?.trim().toLowerCase() === 'scheduled' ? 'Scheduled' : 'OnDemand';
}

function computePendingHumanReviewCount(batchResult: RunCanonProposalReviewBatchResult): number {
    // Blind-sample safe (Decision A50) & distinct from AIReviewBacklogCount (M8): counts AI-reviewed
    // proposals that were not auto-promoted and now await a human steward decision.
    return Math.max(0, batchResult.ReviewedCount - batchResult.AutoPromotedCount);
}

function computeAutoPromotionErrorCount(batchResult: RunCanonProposalReviewBatchResult): number {
    return batchResult.Items.filter((item) => Boolean(item.AutoPromotionError)).length;
}

const HARD_STOP_DREAMING_SKIP_CODES: ReadonlySet<CanonDreamingSkippedCode> = new Set([
    'DISABLED',
    'ZERO_COST_CAP',
    'PROMPTS_INACTIVE',
    'INSUFFICIENT_MODELS',
]);

function resolvePriorHardBlock(
    scope: CanonLearningCycleWorkflowScopeFrame | null,
    level: 'step0' | 'step1' | 'step2',
): { readonly Code: CanonLearningCycleWorkflowErrorCode; readonly Message: string } | null {
    if (!scope) {
        return null;
    }
    if (scope.State.Step0Blocked && scope.State.Step0ErrorCode) {
        return {
            Code: scope.State.Step0ErrorCode,
            Message: scope.State.Step0ErrorMessage || 'Prior memory synchronization stage halted with a hard block.',
        };
    }
    if (level === 'step0') {
        return null;
    }
    if (
        scope.State.Step1Blocked !== false &&
        scope.State.Step1ErrorCode &&
        scope.State.Step1ErrorCode !== 'PARTIAL_FAILURE'
    ) {
        return {
            Code: scope.State.Step1ErrorCode,
            Message: scope.State.Step1ErrorMessage || 'Prior dreaming stage halted with a hard block.',
        };
    }
    if (level === 'step2' && scope.State.Step2Blocked && scope.State.Step2ErrorCode) {
        return {
            Code: scope.State.Step2ErrorCode,
            Message: scope.State.Step2ErrorMessage || 'Prior verification/review stage halted with a hard block.',
        };
    }
    return null;
}

// ── Step 1: Run Dreaming Stage ──────────────────────────────────────────────────────────────

/**
 * Step 1 of `Agent Learning: Canon Cycle Workflow`: enforces create permissions, cross-user scope,
 * `canon.learning.dreamingEnabled`, D33 proposer/falsifier separation, and cost caps via
 * {@link CanonDreamingCycleService}. Subclass at priority 2 to customize dreaming execution.
 */
@RegisterClass(BaseAction, AGENT_LEARNING_CYCLE_ACTION_NAMES.RunDreamingStage)
export class AgentLearningRunDreamingStageAction extends BaseAction {
    public static readonly AuthorizesCaller = true;
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const ctx = resolveActionContext(params, AGENT_LEARNING_CYCLE_ACTION_NAMES.RunDreamingStage);
        if ('ErrorResult' in ctx) {
            return ctx.ErrorResult;
        }
        const { User: user, Provider: provider } = ctx;
        const scope = resolveMatchingWorkflowScope(user);
        const abortSignal = CombineAbortSignals(params.AbortSignal, scope?.AbortSignal);

        if (abortSignal?.aborted) {
            return this.failStep1(params, scope, 'CANCELLED', 'Dreaming stage cancelled by AbortSignal.');
        }

        const priorBlock = resolvePriorHardBlock(scope, 'step0');
        if (priorBlock) {
            return this.failStep1(params, scope, 'PRIOR_STAGE_BLOCKED', priorBlock.Message);
        }

        try {
            // Astra M6: When running inside a workflow scope, honor frozen caller-authorized targets
            // so custom/cloned Flows cannot broaden user, company, or agent scope.
            const scopedUserId = scope ? scope.AuthorizedTargets.UserID : (GetGraphActionString(params, 'UserID') ?? null);
            const requestForUserId = scope
                ? scope.AuthorizedTargets.RequestForUserID
                : (GetGraphActionString(params, 'RequestForUserID') ?? null);
            const userScopeDenial =
                CheckCrossUserScopeAuthorization(scopedUserId, 'UserID', user) ??
                CheckCrossUserScopeAuthorization(requestForUserId, 'RequestForUserID', user);
            if (userScopeDenial) {
                return this.failStep1(params, scope, 'ACCESS_DENIED', userScopeDenial);
            }

            const agentIdOrName = scope
                ? (scope.AuthorizedTargets.AgentID ?? scope.AuthorizedTargets.AgentName ?? undefined)
                : (GetGraphActionString(params, 'AgentID') ?? GetGraphActionString(params, 'AgentName'));
            const explicitRunDreaming = getOptionalBoolean(params, 'RunDreaming');
            // M6: When invoked inside a workflow scope, caller-disabled RunDreaming is an immutable
            // upper bound that a cloned/custom Flow cannot escalate.
            const shouldRunDreaming =
                scope !== null && scope.Flags.RunDreaming === false
                    ? false
                    : explicitRunDreaming !== undefined
                      ? explicitRunDreaming
                      : scope !== null
                        ? scope.Flags.RunDreaming
                        : Boolean(agentIdOrName);

            if (!shouldRunDreaming) {
                return this.skipDreamingStage(params, scope);
            }

            if (scope?.State.StoppedForUnknownCost) {
                return this.failStep1(
                    params,
                    scope,
                    'UNKNOWN_COST_STOP',
                    'Dreaming stage halted: a prior paid stage encountered unknown model cost (A2).',
                );
            }

            // Astra M11 / R2-L8: Strictly validate numeric domains so malformed or out-of-range inputs
            // fail closed with INVALID_CONFIGURATION instead of silently coercing.
            const parsedMaxCost = ParseStrictOptionalNumber(params, 'MaxCostUSD', { Min: 0 });
            const parsedMinGateProb = ParseStrictOptionalNumber(params, 'MinGateProbability', { Min: 0, Max: 1 });
            const parsedMaxSamples = ParseStrictOptionalNumber(params, 'MaxSamples', { Min: 1, Integer: true });
            const parsedMaxSampleScanRows = ParseStrictOptionalNumber(params, 'MaxSampleScanRows', {
                Min: 1,
                Integer: true,
            });
            const numericErr =
                (!parsedMaxCost.Valid && parsedMaxCost.ErrorMessage) ||
                (!parsedMinGateProb.Valid && parsedMinGateProb.ErrorMessage) ||
                (!parsedMaxSamples.Valid && parsedMaxSamples.ErrorMessage) ||
                (!parsedMaxSampleScanRows.Valid && parsedMaxSampleScanRows.ErrorMessage) ||
                null;
            if (numericErr) {
                return this.failStep1(params, scope, 'INVALID_CONFIGURATION', numericErr);
            }

            const preflight = await this.validateAndResolveDreamingInputs(params, agentIdOrName, scope, user, provider);
            if ('ErrorCode' in preflight) {
                return this.failStep1(params, scope, preflight.ErrorCode, preflight.Message);
            }
            if (preflight.TargetAgentIDs.length === 0) {
                return this.skipDreamingStage(
                    params,
                    scope,
                    'No active memory-enabled agents configured for dreaming ($0 no-op).',
                );
            }

            const dryRun = scope?.Flags.DryRun === true || GetGraphActionBoolean(params, 'DryRun', false);
            const hostConfig = await ResolveCanonContextConfig(user, provider);
            const paramMaxCost = parsedMaxCost.Valid ? parsedMaxCost.Value : undefined;
            // Astra H3 / M6 / Opus M8: Bound Step 1 by immutable CallerBudgetCapUSD minus cumulative spend,
            // reserving 25% of shared positive workflow budget for Step 2 AI Review when both stages run.
            const cumulativeSpent = scope?.State.CumulativeSpentUSD ?? 0;
            const callerOrParamCap =
                scope?.CallerBudgetCapUSD !== undefined
                    ? paramMaxCost !== undefined
                        ? Math.min(scope.CallerBudgetCapUSD, paramMaxCost)
                        : scope.CallerBudgetCapUSD
                    : paramMaxCost;
            const effectiveTotalBudget =
                callerOrParamCap !== undefined
                    ? Math.max(0, Math.min(hostConfig.MaxDreamCycleCostUSD, callerOrParamCap) - cumulativeSpent)
                    : undefined;
            const DREAMING_SHARED_BUDGET_SHARE = 0.75; // Reserves 25% of shared workflow budget for Step 2 AI Review when both stages run
            const reserveForReview = Boolean(
                scope && !dryRun && scope.Flags.RunAIReview && effectiveTotalBudget !== undefined && effectiveTotalBudget > 0,
            );
            const effectiveDreamingBudget =
                effectiveTotalBudget !== undefined
                    ? reserveForReview
                        ? Math.round(effectiveTotalBudget * DREAMING_SHARED_BUDGET_SHARE * 1_000_000) / 1_000_000
                        : Math.round(effectiveTotalBudget * 1_000_000) / 1_000_000
                    : undefined;

            const executedByAgentRunId = AgentExecutionContext.Instance.GetCurrent()?.AgentRunID ?? null;
            const baseInput = {
                CompanyID: scope ? scope.AuthorizedTargets.CompanyID : (GetGraphActionString(params, 'CompanyID') ?? null),
                UserID: scopedUserId,
                ExecutedByAgentRunID: executedByAgentRunId,
                MinGateProbability: parsedMinGateProb.Valid ? parsedMinGateProb.Value : undefined,
                MaxSamples: parsedMaxSamples.Valid ? parsedMaxSamples.Value : undefined,
                MaxSampleScanRows: parsedMaxSampleScanRows.Valid ? parsedMaxSampleScanRows.Value : undefined,
                AIConfigurationID: preflight.AIConfigurationID,
                ProposerModelID: GetGraphActionString(params, 'ProposerModelID') ?? null,
                FalsifierModelID: GetGraphActionString(params, 'FalsifierModelID') ?? null,
                RequestForUserID: requestForUserId,
                DryRun: dryRun,
                AbortSignal: abortSignal,
            };

            if (scope) {
                scope.State.ActivePaidStageCount = (scope.State.ActivePaidStageCount ?? 0) + 1;
            }
            let result: RunDreamingCycleResult;
            try {
                result =
                    preflight.TargetAgentIDs.length === 1
                        ? await this.RunDreamingCycle(
                              {
                                  ...baseInput,
                                  AgentID: preflight.TargetAgentIDs[0],
                                  MaxCostUSD: effectiveDreamingBudget,
                              },
                              user,
                              provider,
                          )
                        : await this.runMultiAgentDreamingUnderSharedBudget(
                              preflight.TargetAgentIDs,
                              baseInput,
                              hostConfig.MaxDreamCycleCostUSD,
                              hostConfig.MaxDreamSampleScanRows,
                              effectiveDreamingBudget,
                              user,
                              provider,
                          );
            } finally {
                if (scope) {
                    scope.State.ActivePaidStageCount = Math.max(0, (scope.State.ActivePaidStageCount ?? 1) - 1);
                }
            }

            const targetLabel =
                preflight.TargetAgentIDs.length === 1
                    ? `agent '${preflight.TargetAgentIDs[0]}'`
                    : `${preflight.TargetAgentIDs.length} memory-enabled agent(s)`;
            return this.buildDreamingStepResult(params, scope, targetLabel, result);
        } catch (err: unknown) {
            // Astra H4 / Opus M1 & L1: Preserve spend & unknown-cost flags from DreamingCycleExecutionError
            // and CanonGovernanceError (e.g. cancellation/governance block after earlier paid prompts)!
            if (err instanceof DreamingCycleExecutionError && scope) {
                scope.State.CumulativeSpentUSD =
                    Math.round(((scope.State.CumulativeSpentUSD ?? 0) + err.SpentCostUSD) * 1_000_000) / 1_000_000;
                if (err.StoppedForUnknownCost) {
                    scope.State.StoppedForUnknownCost = true;
                }
            } else if (err instanceof CanonGovernanceError && scope) {
                if (typeof err.AccruedCostUSD === 'number' && err.AccruedCostUSD > 0) {
                    scope.State.CumulativeSpentUSD =
                        Math.round(((scope.State.CumulativeSpentUSD ?? 0) + err.AccruedCostUSD) * 1_000_000) / 1_000_000;
                }
                // Astra R7-M11 / Opus R7-L1: Propagate unknown-cost flag independently of numeric AccruedCostUSD!
                if (err.HasUnknownCost === true) {
                    scope.State.StoppedForUnknownCost = true;
                }
            }
            if (abortSignal?.aborted) {
                return this.failStep1(params, scope, 'CANCELLED', 'Dreaming stage cancelled by AbortSignal.');
            }
            if (err instanceof DreamingCycleExecutionError && err.StoppedForUnknownCost) {
                return this.failStep1(
                    params,
                    scope,
                    'UNKNOWN_COST_STOP',
                    'Dreaming stage stopped fail-closed due to unknown model cost (A2).',
                );
            }
            const sanitized = LogAndSanitizeStepError(
                err,
                'AgentLearningRunDreamingStageAction',
                'Dreaming stage encountered an unexpected error',
            );
            if (sanitized.GovernanceCode) {
                return this.failStep1(
                    params,
                    scope,
                    MapGovernanceErrorToWorkflowCode(sanitized.GovernanceCode),
                    sanitized.SafeMessage,
                );
            }
            // R2-H3: Non-governance runtime failure isolates cleanly so Steps 2-5 can still run and report PARTIAL_FAILURE.
            return this.failRecoverableStep1(params, scope, sanitized.SafeMessage);
        }
    }

    /**
     * Overrideable hook discovering active org-shared memory-enabled agents for dreaming when no
     * single agent is pinned, using {@link IsAgentMemoryEligible} (cascaded effective properties)
     * and fair least-recently-dreamed ordering so later agents are never starved (H6 / M7 / R2-M4).
     */
    protected async DiscoverDreamingTargetAgentIds(
        contextUser: UserInfo,
        provider: IMetadataProvider,
        excludeAgentId?: string | null,
    ): Promise<string[]> {
        const aiEngine = GetProviderScopedAIEngine(provider, contextUser);
        if (!aiEngine.Loaded) {
            await aiEngine.Config(false, contextUser, provider);
        }
        const agents = (aiEngine.Agents ?? []) as MJAIAgentEntityExtended[];
        const eligible = agents
            .filter((a) =>
                IsAgentMemoryEligible(a, {
                    ExcludeAgentIDs: [excludeAgentId],
                    ExcludeSystemLearningAgents: true,
                    ExcludePersonalInstances: true,
                    Provider: provider,
                    ContextUser: contextUser,
                }),
            )
            .sort((a, b) => (a.Name ?? '').localeCompare(b.Name ?? '') || a.ID.localeCompare(b.ID));

        const orderedIds = eligible.map((a) => a.ID);
        if (orderedIds.length <= 1) {
            return orderedIds;
        }
        return this.OrderAgentsByLeastRecentlyDreamed(orderedIds, contextUser, provider);
    }

    /**
     * Overrideable fair-rotation sorter ordering never-dreamed and oldest-dreamed agents first
     * so repeated budget-capped cycles on one agent never starve sibling agents (H6 / R2-M4).
     */
    protected async OrderAgentsByLeastRecentlyDreamed(
        agentIds: readonly string[],
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<string[]> {
        if (agentIds.length <= 1) {
            return [...agentIds];
        }
        try {
            const rv = RunView.FromMetadataProvider(provider);
            const latestMsByAgent = new UUIDMap<number>();
            // Astra M9 / Opus LOW-2: Query strictly CycleType='Dreaming' per eligible agent (MaxRows=1 each)
            // in bounded parallel batches so non-Dreaming cycles and global row caps never starve any agent.
            const FAIR_ROTATION_QUERY_BATCH_SIZE = 10; // Bounds concurrent per-agent latest-dreaming lookups
            for (let offset = 0; offset < agentIds.length; offset += FAIR_ROTATION_QUERY_BATCH_SIZE) {
                const batch = agentIds.slice(offset, offset + FAIR_ROTATION_QUERY_BATCH_SIZE);
                const batchResults = await Promise.all(
                    batch.map((id) =>
                        rv.RunView<Pick<MJAIAgentLearningCycleEntity, 'AgentID' | 'StartedAt'>>(
                            {
                                EntityName: LEARNING_CYCLES_ENTITY,
                                Fields: ['AgentID', 'StartedAt'],
                                ExtraFilter: `[AgentID] = '${EscapeSQLString(id)}' AND [CycleType] = 'Dreaming' AND [Status] IN ('Complete', 'Failed')`,
                                OrderBy: '[StartedAt] DESC',
                                MaxRows: 1,
                                ResultType: 'simple',
                            },
                            contextUser,
                        ),
                    ),
                );
                for (let i = 0; i < batch.length; i++) {
                    const res = batchResults[i];
                    if (!res.Success) {
                        LogError(
                            `AgentLearningRunDreamingStageAction: fair-rotation query failed for agent '${batch[i]}' (${res.ErrorMessage ?? 'unknown error'}); falling back to name order.`,
                        );
                        return [...agentIds];
                    }
                    const latest = res.Results?.[0];
                    if (latest?.StartedAt) {
                        const ms = new Date(latest.StartedAt).getTime();
                        latestMsByAgent.Set(batch[i], Number.isFinite(ms) ? ms : 0);
                    }
                }
            }
            const baseOrder = new UUIDMap<number>();
            agentIds.forEach((id, idx) => baseOrder.Set(id, idx));
            return [...agentIds].sort((a, b) => {
                const aMs = latestMsByAgent.Get(a) ?? -1;
                const bMs = latestMsByAgent.Get(b) ?? -1;
                if (aMs !== bMs) {
                    return aMs - bMs; // Never-dreamed (-1) and oldest-dreamed come first
                }
                return (baseOrder.Get(a) ?? 0) - (baseOrder.Get(b) ?? 0);
            });
        } catch (err: unknown) {
            const detail = err instanceof Error ? err.message : String(err);
            LogError(`AgentLearningRunDreamingStageAction: fair-rotation sort fell back to name order: ${detail}`);
            return [...agentIds];
        }
    }

    /** Overrideable hook executing the compiled {@link CanonDreamingCycleService}. */
    protected async RunDreamingCycle(
        input: RunDreamingCycleInput,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<RunDreamingCycleResult> {
        const service = new CanonDreamingCycleService();
        return service.RunCycle(input, contextUser, provider);
    }

    private async runMultiAgentDreamingUnderSharedBudget(
        targetAgentIds: readonly string[],
        baseInput: Omit<RunDreamingCycleInput, 'AgentID' | 'MaxCostUSD'>,
        hostCap: number,
        defaultMaxSampleScanRows: number,
        requestedMaxCostUSD: number | undefined,
        user: UserInfo,
        provider: IMetadataProvider,
    ): Promise<RunDreamingCycleResult> {
        const sharedBudgetCap =
            requestedMaxCostUSD !== undefined ? Math.min(hostCap, requestedMaxCostUSD) : hostCap;

        let anyExecuted = false;
        let lastCycleId: string | null = null;
        const learningCycleIds: string[] = [];
        let lastSkippedCode: CanonDreamingSkippedCode | undefined;
        let lastSkippedReason: string | undefined;
        let samplesProcessed = 0;
        let proposalsGenerated = 0;
        let proposalsAwaitingApproval = 0;
        let proposalsFilteredOut = 0;
        let totalCostUSD = 0;
        let stoppedAtCostCap = false;
        let stoppedForUnknownCost = false;
        let sampleScanLimitHit = false;
        let maxSampleScanRows = defaultMaxSampleScanRows;
        let partialFailureCount = 0;
        const capsHit = new Set<string>();
        const promptRunIds: string[] = [];
        const outcomes: RunDreamingCycleResult['Outcomes'][number][] = [];

        if (sharedBudgetCap <= 0) {
            return {
                Executed: false,
                SkippedCode: 'ZERO_COST_CAP',
                SkippedReason: 'Canon dreaming cycle skipped: effective MaxCostUSD is 0 ($0 cost cap).',
                LearningCycleID: null,
                LearningCycleIDs: [],
                SamplesProcessed: 0,
                ProposalsGenerated: 0,
                ProposalsFilteredOut: 0,
                TotalCostUSD: 0,
                MaxCostUSD: 0,
                StoppedAtCostCap: false,
                StoppedForUnknownCost: false,
                SampleScanLimitHit: false,
                MaxSampleScanRows: defaultMaxSampleScanRows,
                CapsHit: [],
                PromptRunIDs: [],
                Outcomes: [],
                PartialFailureCount: 0,
            };
        }

        for (const agentId of targetAgentIds) {
            if (baseInput.AbortSignal?.aborted) {
                throw new CanonGovernanceError(
                    'CANCELLED',
                    'Dreaming stage cancelled by AbortSignal.',
                    undefined,
                    totalCostUSD > 0 ? totalCostUSD : undefined,
                );
            }
            const remainingBudget = sharedBudgetCap - totalCostUSD;
            if (remainingBudget <= 0) {
                stoppedAtCostCap = true;
                capsHit.add('maxDreamCycleCostUSD');
                break;
            }
            let res: RunDreamingCycleResult;
            try {
                res = await this.RunDreamingCycle(
                    {
                        ...baseInput,
                        AgentID: agentId,
                        MaxCostUSD: remainingBudget,
                    },
                    user,
                    provider,
                );
            } catch (agentErr: unknown) {
                // R2-H3 / Astra H4 / Opus M1 & L1: Propagate governance/cancellation blocks fail-closed
                // while carrying cumulative spend from prior agents + the throwing agent!
                if (agentErr instanceof CanonGovernanceError) {
                    const agentSpend =
                        typeof agentErr.AccruedCostUSD === 'number' && agentErr.AccruedCostUSD > 0
                            ? agentErr.AccruedCostUSD
                            : 0;
                    const combinedSpend = Math.round((totalCostUSD + agentSpend) * 1_000_000) / 1_000_000;
                    const combinedUnknown = stoppedForUnknownCost || agentErr.HasUnknownCost === true;
                    if (
                        (combinedSpend > 0 && combinedSpend !== agentErr.AccruedCostUSD) ||
                        (combinedUnknown && agentErr.HasUnknownCost !== true)
                    ) {
                        throw new CanonGovernanceError(
                            agentErr.Code,
                            agentErr.message,
                            agentErr.SafeMessage,
                            combinedSpend > 0 ? combinedSpend : agentErr.AccruedCostUSD,
                            combinedUnknown || undefined,
                        );
                    }
                    throw agentErr;
                }
                if (baseInput.AbortSignal?.aborted) {
                    // Astra R11-M5: Merge spend & unknown-cost flags from the currently failing agent
                    // BEFORE propagating cancellation so multi-agent totals never lose in-flight billing!
                    let cancelSpend = totalCostUSD;
                    let cancelUnknown = stoppedForUnknownCost;
                    if (agentErr instanceof DreamingCycleExecutionError) {
                        cancelSpend = Math.round((cancelSpend + agentErr.SpentCostUSD) * 1_000_000) / 1_000_000;
                        if (agentErr.StoppedForUnknownCost) {
                            cancelUnknown = true;
                        }
                        promptRunIds.push(...agentErr.PromptRunIDs);
                    }
                    if (cancelSpend > 0 || cancelUnknown) {
                        throw new CanonGovernanceError(
                            'CANCELLED',
                            'Dreaming stage cancelled by AbortSignal.',
                            undefined,
                            cancelSpend > 0 ? cancelSpend : undefined,
                            cancelUnknown || undefined,
                        );
                    }
                    throw agentErr;
                }
                partialFailureCount++;
                if (agentErr instanceof DreamingCycleExecutionError) {
                    totalCostUSD += agentErr.SpentCostUSD;
                    promptRunIds.push(...agentErr.PromptRunIDs);
                    LogAndSanitizeStepError(
                        agentErr,
                        `AgentLearningRunDreamingStageAction.Agent[${agentId}]`,
                        'Per-agent dreaming execution failed after executing prompts',
                    );
                    if (agentErr.StoppedForUnknownCost) {
                        stoppedForUnknownCost = true;
                        break;
                    }
                    if (totalCostUSD >= sharedBudgetCap) {
                        stoppedAtCostCap = true;
                        capsHit.add('maxDreamCycleCostUSD');
                        break;
                    }
                    continue;
                }
                LogAndSanitizeStepError(
                    agentErr,
                    `AgentLearningRunDreamingStageAction.Agent[${agentId}]`,
                    'Per-agent dreaming execution failed',
                );
                continue;
            }
            maxSampleScanRows = res.MaxSampleScanRows;
            samplesProcessed += res.SamplesProcessed;
            proposalsGenerated += res.ProposalsGenerated;
            proposalsAwaitingApproval += res.ProposalsAwaitingApproval ?? 0;
            proposalsFilteredOut += res.ProposalsFilteredOut;
            totalCostUSD += res.TotalCostUSD;
            partialFailureCount += res.PartialFailureCount ?? 0;
            sampleScanLimitHit = sampleScanLimitHit || res.SampleScanLimitHit;
            for (const c of res.CapsHit) capsHit.add(c);
            promptRunIds.push(...res.PromptRunIDs);
            outcomes.push(...res.Outcomes);
            if (res.LearningCycleID) {
                lastCycleId = res.LearningCycleID;
                learningCycleIds.push(res.LearningCycleID);
            }
            if (res.Executed) {
                anyExecuted = true;
            } else {
                if ((res.InfrastructureError || res.SkippedCode === 'INFRASTRUCTURE_ERROR') && (res.PartialFailureCount ?? 0) === 0) {
                    partialFailureCount++;
                }
                if (res.SkippedCode) {
                    lastSkippedCode = res.SkippedCode;
                }
                if (res.SkippedReason) {
                    lastSkippedReason = res.SkippedReason;
                }
                if (res.SkippedCode && HARD_STOP_DREAMING_SKIP_CODES.has(res.SkippedCode)) {
                    break;
                }
            }
            if (res.StoppedForUnknownCost) {
                stoppedForUnknownCost = true;
                break;
            }
            if (res.StoppedAtCostCap || totalCostUSD >= sharedBudgetCap) {
                stoppedAtCostCap = true;
                capsHit.add('maxDreamCycleCostUSD');
                break;
            }
        }

        return {
            Executed: anyExecuted,
            SkippedCode: anyExecuted ? undefined : lastSkippedCode ?? 'NO_NEW_ACTIVITY',
            SkippedReason: anyExecuted
                ? undefined
                : lastSkippedReason ?? 'No eligible dreaming activity across active agents ($0 no-op).',
            LearningCycleID: lastCycleId,
            LearningCycleIDs: learningCycleIds,
            SamplesProcessed: samplesProcessed,
            ProposalsGenerated: proposalsGenerated,
            ProposalsAwaitingApproval: proposalsAwaitingApproval,
            ProposalsFilteredOut: proposalsFilteredOut,
            TotalCostUSD: totalCostUSD,
            MaxCostUSD: sharedBudgetCap,
            StoppedAtCostCap: stoppedAtCostCap,
            StoppedForUnknownCost: stoppedForUnknownCost,
            SampleScanLimitHit: sampleScanLimitHit,
            MaxSampleScanRows: maxSampleScanRows,
            CapsHit: [...capsHit],
            PromptRunIDs: promptRunIds,
            Outcomes: outcomes,
            PartialFailureCount: partialFailureCount,
        };
    }

    private async validateAndResolveDreamingInputs(
        params: RunActionParams,
        agentIdOrName: string | undefined,
        scope: CanonLearningCycleWorkflowScopeFrame | null,
        user: UserInfo,
        provider: IMetadataProvider,
    ): Promise<
        | { readonly TargetAgentIDs: string[]; readonly AIConfigurationID: string | null }
        | { readonly ErrorCode: CanonLearningCycleWorkflowErrorCode; readonly Message: string }
    > {
        const authDenial = CheckLearningCycleAuthorization(user, provider);
        if (authDenial) {
            return { ErrorCode: 'ACCESS_DENIED', Message: authDenial };
        }
        const aiConfigName = GetGraphActionString(params, 'AIConfigurationName');
        let aiConfigId: string | null = null;
        if (aiConfigName) {
            const aiEngine = GetProviderScopedAIEngine(provider, user);
            await aiEngine.Config(false, user, provider);
            const match = aiEngine.Configurations?.find(
                (c) => (c.Name ?? '').trim().toLowerCase() === aiConfigName.toLowerCase(),
            );
            if (!match) {
                return {
                    ErrorCode: 'INVALID_CONFIGURATION',
                    Message: `AI Configuration '${aiConfigName}' was not found.`,
                };
            }
            aiConfigId = match.ID;
        }
        if (agentIdOrName) {
            const agentId = await ResolveTargetAgentId(
                agentIdOrName,
                user,
                provider,
                'AgentLearningRunDreamingStageAction',
            );
            if (!agentId) {
                return {
                    ErrorCode: 'AGENT_NOT_FOUND',
                    Message: `AI Agent '${agentIdOrName}' was not found or is not accessible.`,
                };
            }
            return { TargetAgentIDs: [agentId], AIConfigurationID: aiConfigId };
        }
        const discovered = await this.DiscoverDreamingTargetAgentIds(
            user,
            provider,
            scope?.WorkflowAgentID ?? null,
        );
        return { TargetAgentIDs: discovered, AIConfigurationID: aiConfigId };
    }

    private skipDreamingStage(
        params: RunActionParams,
        scope: CanonLearningCycleWorkflowScopeFrame | null,
        reason = 'Dreaming stage skipped (RunDreaming = false or no target agent specified).',
    ): ActionResultSimple {
        if (scope) {
            scope.State.DreamingSkipped = true;
        }
        this.writeDreamingOutputs(params, {
            DreamingCompleted: true,
            DreamingBlocked: false,
            DreamingPartialFailure: false,
            DreamingExecuted: false,
            DreamingSkipped: true,
            LearningCycleID: null,
            SamplesProcessed: 0,
            ProposalsGenerated: 0,
            ProposalsAwaitingApproval: 0,
            ProposalsFilteredOut: 0,
            DreamingCostUSD: 0,
            StoppedAtCostCap: false,
        });
        return {
            Success: true,
            ResultCode: 'SKIPPED',
            Message: reason,
        };
    }

    private buildDreamingStepResult(
        params: RunActionParams,
        scope: CanonLearningCycleWorkflowScopeFrame | null,
        targetLabel: string,
        result: RunDreamingCycleResult,
    ): ActionResultSimple {
        if (scope) {
            scope.State.DreamingResult = result;
            scope.State.DreamingSkipped = !result.Executed;
            scope.State.CumulativeSpentUSD =
                Math.round(((scope.State.CumulativeSpentUSD ?? 0) + result.TotalCostUSD) * 1_000_000) / 1_000_000;
            if (result.StoppedForUnknownCost) {
                scope.State.StoppedForUnknownCost = true;
            }
        }
        if (result.StoppedForUnknownCost) {
            this.writeDreamingOutputs(params, {
                DreamingCompleted: false,
                DreamingBlocked: true,
                DreamingPartialFailure: false,
                DreamingExecuted: result.Executed,
                DreamingSkipped: false,
                LearningCycleID: result.LearningCycleID,
                SamplesProcessed: result.SamplesProcessed,
                ProposalsGenerated: result.ProposalsGenerated,
                ProposalsAwaitingApproval: result.ProposalsAwaitingApproval ?? 0,
                ProposalsFilteredOut: result.ProposalsFilteredOut,
                DreamingCostUSD: result.TotalCostUSD,
                StoppedAtCostCap: result.StoppedAtCostCap,
            });
            return this.failStep1(
                params,
                scope,
                'UNKNOWN_COST_STOP',
                `Dreaming stage stopped fail-closed due to unknown model cost (A2). Processed ${result.SamplesProcessed} sample(s).`,
            );
        }

        const isInfraError = result.InfrastructureError === true || result.SkippedCode === 'INFRASTRUCTURE_ERROR';
        const effectivePartialFailures =
            (result.PartialFailureCount ?? 0) > 0 ? (result.PartialFailureCount ?? 0) : isInfraError ? 1 : 0;
        const hasPartialFailures = effectivePartialFailures > 0 || isInfraError;
        // Opus R16-M4: Dreaming infrastructure/lease failures are always non-blocking partial
        // failures regardless of agent order (first, last, or single agent), matching the Step 1
        // architectural rule so Steps 2-5 (AI review, provisional expiry, finalization) still run
        // while the workflow still records Step1ErrorCode='PARTIAL_FAILURE' and ends Success:false.
        this.writeDreamingOutputs(params, {
            DreamingCompleted: !hasPartialFailures,
            DreamingBlocked: false,
            DreamingPartialFailure: hasPartialFailures,
            DreamingExecuted: result.Executed,
            DreamingSkipped: !result.Executed && !hasPartialFailures,
            LearningCycleID: result.LearningCycleID,
            SamplesProcessed: result.SamplesProcessed,
            ProposalsGenerated: result.ProposalsGenerated,
            ProposalsAwaitingApproval: result.ProposalsAwaitingApproval ?? 0,
            ProposalsFilteredOut: result.ProposalsFilteredOut,
            DreamingCostUSD: result.TotalCostUSD,
            StoppedAtCostCap: result.StoppedAtCostCap,
        });
        if (hasPartialFailures) {
            const failCode: CanonLearningCycleWorkflowErrorCode = 'PARTIAL_FAILURE';
            const safeMsg = isInfraError && !result.Executed
                ? (result.SkippedReason ?? `Dreaming stage failed due to lease/storage infrastructure error for ${targetLabel}.`)
                : `Dreaming stage encountered ${effectivePartialFailures} partial error(s) for ${targetLabel} ` +
                  `(${result.SamplesProcessed} sample(s), ${result.ProposalsGenerated} proposal(s) generated, ` +
                  `total cost $${result.TotalCostUSD.toFixed(6)}).`;
            if (scope) {
                scope.State.Step1Blocked = false;
                scope.State.Step1ErrorCode = failCode;
                scope.State.Step1ErrorMessage = safeMsg;
            }
            return { Success: false, ResultCode: failCode, Message: safeMsg };
        }
        if (!result.Executed) {
            const isExplicitlyDisabled =
                result.SkippedCode === 'DISABLED' ||
                (result.SkippedCode === undefined && (result.SkippedReason ?? '').includes('dreamingEnabled = false'));
            return {
                Success: true,
                ResultCode: isExplicitlyDisabled ? 'DISABLED' : 'SKIPPED',
                Message: isExplicitlyDisabled
                    ? 'Dreaming stage skipped (canon.learning.dreamingEnabled = false).'
                    : result.SkippedReason ?? 'Dreaming stage skipped ($0 no-op).',
            };
        }
        return {
            Success: true,
            ResultCode: result.StoppedAtCostCap ? 'COST_CAP_REACHED' : 'SUCCESS',
            Message:
                `Dreaming stage completed for ${targetLabel}: ${result.SamplesProcessed} sample(s), ` +
                `${result.ProposalsGenerated} proposal(s) generated, ${result.ProposalsFilteredOut} filtered, ` +
                `total cost $${result.TotalCostUSD.toFixed(6)}.`,
        };
    }

    private failStep1(
        params: RunActionParams,
        scope: CanonLearningCycleWorkflowScopeFrame | null,
        code: CanonLearningCycleWorkflowErrorCode,
        message: string,
    ): ActionResultSimple {
        SetGraphActionOutput(params, 'DreamingCompleted', false);
        SetGraphActionOutput(params, 'DreamingBlocked', true);
        SetGraphActionOutput(params, 'DreamingPartialFailure', false);
        if (scope) {
            scope.State.Step1Blocked = true;
            scope.State.Step1ErrorCode = code;
            scope.State.Step1ErrorMessage = message;
        }
        return {
            Success: false,
            ResultCode: code === 'WORKFLOW_EXECUTION_FAILED' ? 'ERROR' : code,
            Message: message,
        };
    }

    private failRecoverableStep1(
        params: RunActionParams,
        scope: CanonLearningCycleWorkflowScopeFrame | null,
        message: string,
    ): ActionResultSimple {
        SetGraphActionOutput(params, 'DreamingCompleted', false);
        SetGraphActionOutput(params, 'DreamingBlocked', false);
        SetGraphActionOutput(params, 'DreamingPartialFailure', true);
        if (scope) {
            scope.State.Step1Blocked = false;
            scope.State.Step1ErrorCode = 'PARTIAL_FAILURE';
            scope.State.Step1ErrorMessage = message;
        }
        return {
            Success: false,
            ResultCode: 'PARTIAL_FAILURE',
            Message: message,
        };
    }

    private writeDreamingOutputs(
        params: RunActionParams,
        outputs: {
            readonly DreamingCompleted: boolean;
            readonly DreamingBlocked: boolean;
            readonly DreamingPartialFailure: boolean;
            readonly DreamingExecuted: boolean;
            readonly DreamingSkipped: boolean;
            readonly LearningCycleID: string | null;
            readonly SamplesProcessed: number;
            readonly ProposalsGenerated: number;
            readonly ProposalsAwaitingApproval: number;
            readonly ProposalsFilteredOut: number;
            readonly DreamingCostUSD: number;
            readonly StoppedAtCostCap: boolean;
        },
    ): void {
        SetGraphActionOutput(params, 'DreamingCompleted', outputs.DreamingCompleted);
        SetGraphActionOutput(params, 'DreamingBlocked', outputs.DreamingBlocked);
        SetGraphActionOutput(params, 'DreamingPartialFailure', outputs.DreamingPartialFailure);
        SetGraphActionOutput(params, 'DreamingExecuted', outputs.DreamingExecuted);
        SetGraphActionOutput(params, 'DreamingSkipped', outputs.DreamingSkipped);
        SetGraphActionOutput(params, 'LearningCycleID', outputs.LearningCycleID ?? '');
        SetGraphActionOutput(params, 'SamplesProcessed', outputs.SamplesProcessed);
        SetGraphActionOutput(params, 'ProposalsGenerated', outputs.ProposalsGenerated);
        SetGraphActionOutput(params, 'ProposalsAwaitingApproval', outputs.ProposalsAwaitingApproval);
        SetGraphActionOutput(params, 'ProposalsFilteredOut', outputs.ProposalsFilteredOut);
        SetGraphActionOutput(params, 'DreamingCostUSD', outputs.DreamingCostUSD);
        SetGraphActionOutput(params, 'StoppedAtCostCap', outputs.StoppedAtCostCap);
    }
}

// ── Step 2: Verify and Review Proposals ─────────────────────────────────────────────────────

interface ParsedStep2Inputs {
    readonly DryRun: boolean;
    readonly GraphName: string | null;
    readonly ProposalID: string | null;
    readonly ResetProposalID: string | null;
    readonly MaxProposals: number | undefined;
    readonly ReplayMaxTrials: number | undefined;
    readonly MaxCostUSD: number | undefined;
    readonly RunCounterfactualReplay: boolean;
    readonly RunAIReview: boolean;
    readonly AutoPromote: boolean;
}

/**
 * Step 2 of `Agent Learning: Canon Cycle Workflow`: enforces per-graph `Use` (`Execute`) permission,
 * optional failed-review reset (only after preflight validation passes per L4), D34 cross-vendor
 * counterfactual replay verification, and independent AI review + governed auto-promotion via
 * {@link RunCanonProposalReviewBatch} (no caller-supplied model override per Finding 734; blind-
 * sample details kept strictly in server memory per Decision A50; all mutations skipped on `DryRun`).
 */
@RegisterClass(BaseAction, AGENT_LEARNING_CYCLE_ACTION_NAMES.VerifyAndReviewProposals)
export class AgentLearningVerifyAndReviewProposalsAction extends BaseAction {
    public static readonly AuthorizesCaller = true;
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const ctx = resolveActionContext(params, AGENT_LEARNING_CYCLE_ACTION_NAMES.VerifyAndReviewProposals);
        if ('ErrorResult' in ctx) {
            return ctx.ErrorResult;
        }
        const { User: user, Provider: provider } = ctx;
        const scope = resolveMatchingWorkflowScope(user);
        const abortSignal = CombineAbortSignals(params.AbortSignal, scope?.AbortSignal);

        if (abortSignal?.aborted) {
            return this.blockStep2(params, scope, 'CANCELLED', 'Proposal verification stage cancelled by AbortSignal.');
        }

        // M3: Refuse to execute if Step 0 or Step 1 hard-blocked (even inside a custom Flow with unconditional edges).
        const priorBlock = resolvePriorHardBlock(scope, 'step1');
        if (priorBlock) {
            return this.blockStep2(params, scope, 'PRIOR_STAGE_BLOCKED', priorBlock.Message);
        }

        const parsedInputs = this.parseStep2Inputs(params, scope);
        if ('ErrorMessage' in parsedInputs) {
            return this.blockStep2(params, scope, 'INVALID_CONFIGURATION', parsedInputs.ErrorMessage);
        }
        const inputs = parsedInputs;
        if (inputs.DryRun) {
            return this.skipStep2(
                params,
                scope,
                'Proposal verification and AI review skipped during DryRun (no durable writes permitted).',
            );
        }
        if (!inputs.RunAIReview && !inputs.RunCounterfactualReplay && !inputs.ResetProposalID) {
            return this.skipStep2(params, scope, 'Proposal verification and AI review stage skipped.');
        }

        try {
            return await this.executeStep2Stages(params, scope, inputs, user, provider, abortSignal);
        } catch (err: unknown) {
            return this.handleStep2Error(params, scope, err, abortSignal);
        }
    }

    /** Overrideable hook resolving authorized graphs under caller's `Use` (`Execute`) permission. */
    protected async ResolveAuthorizedGraphIds(
        graphName: string | null,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<
        | { readonly GraphIDs: string[]; readonly NoActiveGraphsInDeployment?: boolean }
        | { readonly ErrorMessage: string }
    > {
        return ResolveAuthorizedGraphsForCaller(graphName, contextUser, provider);
    }

    /** Overrideable hook delegating to {@link ResetFailedCanonProposalReview}. */
    protected async ResetFailedProposalReview(
        proposalId: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        abortSignal?: AbortSignal,
        validateBeforeResetInTx?: () => Promise<void>,
        additionalLockProposalId?: string | null,
    ): Promise<void> {
        await ResetFailedCanonProposalReview(
            proposalId,
            contextUser,
            provider,
            abortSignal,
            validateBeforeResetInTx,
            additionalLockProposalId,
        );
    }

    /**
     * Overrideable pre-reset replay eligibility check delegating to {@link ValidateProposalEligibleForReplay}
     * so combined `ResetProposalID` + `RunCounterfactualReplay` requests refuse invalid/settled
     * replay targets BEFORE mutating the reset proposal (M3 / R2-L11).
     */
    protected async ValidateReplayEligibility(
        params: Pick<RunCanonProposalReplayVerificationParams, 'ProposalID' | 'GraphID' | 'ContextUser' | 'Provider' | 'AbortSignal'>,
    ): Promise<void> {
        await ValidateProposalEligibleForReplay(params);
    }

    /** Overrideable hook delegating to {@link RunCanonProposalReplayVerification}. */
    protected async RunReplayVerification(
        params: RunCanonProposalReplayVerificationParams,
    ): Promise<RunCanonProposalReplayVerificationResult> {
        return RunCanonProposalReplayVerification(params);
    }

    /** Overrideable hook delegating to {@link RunCanonProposalReviewBatch}. */
    protected async RunProposalReviewBatch(
        params: RunCanonProposalReviewBatchParams,
    ): Promise<RunCanonProposalReviewBatchResult> {
        return RunCanonProposalReviewBatch(params);
    }

    private parseStep2Inputs(
        params: RunActionParams,
        scope: CanonLearningCycleWorkflowScopeFrame | null,
    ): ParsedStep2Inputs | { readonly ErrorMessage: string } {
        const parsedMaxProposals = ParseStrictOptionalNumber(params, 'MaxProposals', { Min: 1, Integer: true });
        if (!parsedMaxProposals.Valid) {
            return { ErrorMessage: parsedMaxProposals.ErrorMessage };
        }
        const parsedReplayMaxTrials = ParseStrictOptionalNumber(params, 'ReplayMaxTrials', { Min: 1, Integer: true });
        if (!parsedReplayMaxTrials.Valid) {
            return { ErrorMessage: parsedReplayMaxTrials.ErrorMessage };
        }
        const parsedMaxCostUSD = ParseStrictOptionalNumber(params, 'MaxCostUSD', { Min: 0 });
        if (!parsedMaxCostUSD.Valid) {
            return { ErrorMessage: parsedMaxCostUSD.ErrorMessage };
        }
        const dryRun = scope?.Flags.DryRun === true || GetGraphActionBoolean(params, 'DryRun', false);
        // M6: Caller-disabled stage flags in scope are immutable upper bounds.
        const runCounterfactualReplay =
            scope !== null && scope.Flags.RunCounterfactualReplay === false
                ? false
                : hasExplicitParam(params, 'RunCounterfactualReplay')
                  ? GetGraphActionBoolean(params, 'RunCounterfactualReplay', false)
                  : scope?.Flags.RunCounterfactualReplay ?? false;
        const hasExplicitRunAIReview = hasExplicitParam(params, 'RunAIReview');
        const runAIReview =
            scope !== null && scope.Flags.RunAIReview === false
                ? false
                : hasExplicitRunAIReview
                  ? GetGraphActionBoolean(params, 'RunAIReview', false)
                  : scope !== null
                    ? scope.Flags.RunAIReview
                    : !runCounterfactualReplay;
        const hasExplicitAutoPromote = hasExplicitParam(params, 'AutoPromote');
        const autoPromote =
            scope !== null && scope.Flags.AutoPromote === false
                ? false
                : hasExplicitAutoPromote
                  ? GetGraphActionBoolean(params, 'AutoPromote', false)
                  : scope !== null
                    ? scope.Flags.AutoPromote
                    : !runCounterfactualReplay;

        // Astra M6: When invoked inside a workflow scope, pin mutation/review targets strictly to
        // the caller's frozen AuthorizedTargets so custom Flows cannot introduce or retarget resets.
        return {
            DryRun: dryRun,
            GraphName: scope ? scope.AuthorizedTargets.GraphName : (GetGraphActionString(params, 'GraphName') ?? null),
            ProposalID: scope ? scope.AuthorizedTargets.ProposalID : (GetGraphActionString(params, 'ProposalID') ?? null),
            ResetProposalID: scope
                ? scope.AuthorizedTargets.ResetProposalID
                : (GetGraphActionString(params, 'ResetProposalID') ?? null),
            MaxProposals: parsedMaxProposals.Value,
            ReplayMaxTrials: parsedReplayMaxTrials.Value,
            MaxCostUSD: parsedMaxCostUSD.Value,
            RunCounterfactualReplay: runCounterfactualReplay,
            RunAIReview: runAIReview,
            AutoPromote: autoPromote,
        };
    }

    private async executeStep2Stages(
        params: RunActionParams,
        scope: CanonLearningCycleWorkflowScopeFrame | null,
        inputs: ParsedStep2Inputs,
        user: UserInfo,
        provider: IMetadataProvider,
        abortSignal?: AbortSignal,
    ): Promise<ActionResultSimple> {
        // L4 / M3 / R2-L11: Validate replay ProposalID, graph authorization, AND replay target
        // eligibility BEFORE committing ResetProposalID so invalid combined calls perform zero DB writes.
        if (inputs.RunCounterfactualReplay && !inputs.ProposalID) {
            return this.blockStep2(
                params,
                scope,
                'MISSING_PROPOSAL_ID',
                'RunCounterfactualReplay=true requires a non-empty ProposalID (Finding 1193).',
            );
        }

        let authorizedGraphIds: string[] | null = null;
        let noActiveGraphsInDeployment = false;
        if (inputs.RunAIReview || (inputs.RunCounterfactualReplay && inputs.GraphName)) {
            const graphResolution = await this.ResolveAuthorizedGraphIds(inputs.GraphName, user, provider);
            if ('ErrorMessage' in graphResolution) {
                return this.blockStep2(params, scope, 'GRAPH_NOT_FOUND', graphResolution.ErrorMessage);
            }
            authorizedGraphIds = graphResolution.GraphIDs;
            noActiveGraphsInDeployment = graphResolution.NoActiveGraphsInDeployment === true;
            mergeAuthorizedGraphIds(scope, authorizedGraphIds);
        }

        const validateReplayBeforeReset =
            inputs.ResetProposalID && inputs.RunCounterfactualReplay && inputs.ProposalID
                ? () =>
                      this.ValidateReplayEligibility({
                          ProposalID: inputs.ProposalID!,
                          GraphID: inputs.GraphName && authorizedGraphIds ? authorizedGraphIds[0] : undefined,
                          ContextUser: user,
                          Provider: provider,
                          AbortSignal: abortSignal,
                      })
                : undefined;

        if (validateReplayBeforeReset) {
            await validateReplayBeforeReset();
        }

        if (inputs.ResetProposalID) {
            // Astra R3-M6: Lock and revalidate both the reset target and any separate replay target
            // in deterministic UUID order inside the reset transaction.
            const additionalLockProposalId =
                inputs.RunCounterfactualReplay && inputs.ProposalID ? inputs.ProposalID : null;
            await this.ResetFailedProposalReview(
                inputs.ResetProposalID,
                user,
                provider,
                abortSignal,
                validateReplayBeforeReset,
                additionalLockProposalId,
            );
            if (scope) {
                scope.State.ResetProposalID = inputs.ResetProposalID;
            }
        }

        // Astra R3-H4 / R4-H1 / Opus R3-M5 & R4-M4: Resolve the authoritative host cost ceiling
        // for EVERY Step 2 paid execution (workflow OR standalone), clamped by caller MaxCostUSD,
        // and track invocation-local spend so replay spend is ALWAYS debited before AI review even
        // when scope is null (standalone action call).
        const needsPaidBudget = Boolean((inputs.RunCounterfactualReplay && inputs.ProposalID) || inputs.RunAIReview);
        let workflowBudgetCap: number | undefined;
        if (needsPaidBudget) {
            const hostCap = (await ResolveCanonContextConfig(user, provider)).MaxDreamCycleCostUSD;
            const scopeCap =
                scope?.CallerBudgetCapUSD !== undefined
                    ? Math.min(hostCap, scope.CallerBudgetCapUSD)
                    : scope?.State.SharedBudgetCapUSD !== undefined
                      ? Math.min(hostCap, scope.State.SharedBudgetCapUSD)
                      : hostCap;
            workflowBudgetCap =
                inputs.MaxCostUSD !== undefined ? Math.max(0, Math.min(scopeCap, inputs.MaxCostUSD)) : scopeCap;
        }
        let localSpentUSD = scope?.State.CumulativeSpentUSD ?? 0;
        let localStoppedForUnknownCost = scope?.State.StoppedForUnknownCost === true;
        const recordLocalSpend = (deltaUSD: number | null | undefined, unknownCost: boolean): void => {
            if (typeof deltaUSD === 'number' && Number.isFinite(deltaUSD) && deltaUSD > 0) {
                localSpentUSD = Math.round((localSpentUSD + deltaUSD) * 1_000_000) / 1_000_000;
                if (scope) {
                    scope.State.CumulativeSpentUSD = localSpentUSD;
                }
            }
            if (unknownCost) {
                localStoppedForUnknownCost = true;
                if (scope) {
                    scope.State.StoppedForUnknownCost = true;
                }
            }
        };
        const computeRemainingBudget = (): number => {
            const cap = workflowBudgetCap ?? 0;
            return Math.max(0, Math.round((cap - localSpentUSD) * 1_000_000) / 1_000_000);
        };

        let replayResult: RunCanonProposalReplayVerificationResult | null = null;
        if (inputs.RunCounterfactualReplay && inputs.ProposalID) {
            if (localStoppedForUnknownCost) {
                return this.blockStep2(
                    params,
                    scope,
                    'UNKNOWN_COST_STOP',
                    'Counterfactual replay halted: a prior paid stage encountered unknown model cost (A2).',
                );
            }
            const remainingReplayBudget = computeRemainingBudget();
            if (scope) {
                scope.State.ActivePaidStageCount = (scope.State.ActivePaidStageCount ?? 0) + 1;
            }
            try {
                replayResult = await this.RunReplayVerification({
                    ProposalID: inputs.ProposalID,
                    GraphID: inputs.GraphName && authorizedGraphIds ? authorizedGraphIds[0] : undefined,
                    MaxTrials: inputs.ReplayMaxTrials,
                    MaxCostUSD: remainingReplayBudget,
                    ContextUser: user,
                    Provider: provider,
                    AbortSignal: abortSignal,
                });
            } finally {
                if (scope) {
                    scope.State.ActivePaidStageCount = Math.max(0, (scope.State.ActivePaidStageCount ?? 1) - 1);
                }
            }
            if (scope) {
                scope.State.ReplayVerificationResult = replayResult;
            }
            recordLocalSpend(replayResult.TotalCostUSD, replayResult.StoppedForUnknownCost === true);
            if (localStoppedForUnknownCost) {
                return this.blockStep2(
                    params,
                    scope,
                    'UNKNOWN_COST_STOP',
                    'Counterfactual replay stopped fail-closed due to unknown model cost (A2).',
                );
            }
        }

        if (!inputs.RunAIReview) {
            return this.buildReplayOrResetOnlyResult(params, inputs.ResetProposalID, replayResult);
        }

        if (noActiveGraphsInDeployment) {
            return this.skipStep2(
                params,
                scope,
                'Proposal AI review skipped: no active Canon graphs configured in deployment ($0 no-op).',
            );
        }

        if (localStoppedForUnknownCost) {
            return this.blockStep2(
                params,
                scope,
                'UNKNOWN_COST_STOP',
                'Proposal AI review halted: a prior paid stage encountered unknown model cost (A2).',
            );
        }

        // Astra R3-H4 / Opus R3-L6: Always enforce remaining budget (host cap clamped by caller cap minus
        // cumulative spend from Dreaming + Replay) for every invocation — never omit MaxCostUSD.
        const remainingReviewBudgetUSD = computeRemainingBudget();

        // Finding 734: NEVER forward a caller-supplied ReviewerModelID.
        if (scope) {
            scope.State.ActivePaidStageCount = (scope.State.ActivePaidStageCount ?? 0) + 1;
        }
        let batchResult: RunCanonProposalReviewBatchResult;
        try {
            batchResult = await this.RunProposalReviewBatch({
                GraphIDs: authorizedGraphIds ?? [],
                ProposalID: inputs.ProposalID,
                MaxProposals: inputs.MaxProposals,
                RunAIReview: true,
                RunProvisionalExpiry: false,
                AutoPromote: inputs.AutoPromote,
                ContextUser: user,
                Provider: provider,
                AbortSignal: abortSignal,
                MaxCostUSD: remainingReviewBudgetUSD,
            });
        } finally {
            if (scope) {
                scope.State.ActivePaidStageCount = Math.max(0, (scope.State.ActivePaidStageCount ?? 1) - 1);
            }
        }
        return this.buildReviewBatchResult(params, scope, batchResult, replayResult);
    }

    private buildReplayOrResetOnlyResult(
        params: RunActionParams,
        resetProposalId: string | null,
        replayResult: RunCanonProposalReplayVerificationResult | null,
    ): ActionResultSimple {
        const replayTrials = replayResult?.VerificationResult?.ReplayTrialsCount ?? 0;
        const replayWinDelta = replayResult?.VerificationResult?.ReplayWinDelta ?? null;
        const replayCostUSD = replayResult?.TotalCostUSD ?? 0;
        const replayStoppedAtCostCap = replayResult?.StoppedAtCostCap === true;
        this.writeReviewOutputs(params, {
            ReviewCompleted: true,
            ReviewBlocked: false,
            ReviewPartialFailure: false,
            ReviewExecuted: Boolean((replayResult && !replayResult.Skipped) || resetProposalId),
            ReviewSkipped: (!replayResult || replayResult.Skipped) && !resetProposalId,
            ReviewCostUSD: replayCostUSD,
            ReviewStoppedAtCostCap: replayStoppedAtCostCap,
            ReviewedCount: 0,
            AutoPromotedCount: 0,
            AutoPromotionErrorCount: 0,
            PendingHumanReviewCount: 0,
            AIReviewBacklogCount: 0,
            FailedReviewCount: 0,
            AttemptCapBacklogCount: 0,
            SkippedReviewCount: 0,
            NonGraphScopeCount: 0,
            ReplayExecuted: Boolean(replayResult && !replayResult.Skipped),
            ReplaySkipped: Boolean(replayResult?.Skipped),
            ReplayTrialsCount: replayTrials,
            ReplayWinDelta: replayWinDelta,
        });
        const parts: string[] = [];
        if (resetProposalId) {
            parts.push(`reset proposal '${resetProposalId}'`);
        }
        if (replayResult) {
            parts.push(
                replayResult.Skipped
                    ? `counterfactual replay skipped (${replayTrials} trial(s))`
                    : `counterfactual replay completed (${replayTrials} trial(s))`,
            );
        }
        return {
            Success: true,
            ResultCode: replayStoppedAtCostCap ? 'COST_CAP_REACHED' : 'SUCCESS',
            Message: `Proposal verification stage completed (${parts.join('; ')}).`,
        };
    }

    private buildReviewBatchResult(
        params: RunActionParams,
        scope: CanonLearningCycleWorkflowScopeFrame | null,
        batchResult: RunCanonProposalReviewBatchResult,
        replayResult: RunCanonProposalReplayVerificationResult | null,
    ): ActionResultSimple {
        if (scope) {
            scope.State.ReviewBatchResult = batchResult;
            scope.State.ReviewSkipped = false;
            scope.State.CumulativeSpentUSD =
                Math.round(((scope.State.CumulativeSpentUSD ?? 0) + (batchResult.TotalCostUSD ?? 0)) * 1_000_000) /
                1_000_000;
            if (batchResult.StoppedForUnknownCost) {
                scope.State.StoppedForUnknownCost = true;
            }
        }
        const pendingHumanReviewCount = computePendingHumanReviewCount(batchResult);
        const autoPromotionErrorCount = computeAutoPromotionErrorCount(batchResult);
        const attemptCapBacklogCount = batchResult.FailedReviewCount;
        const hasPartialFailure = batchResult.FailedCount > 0;
        const replayTrials = replayResult?.VerificationResult?.ReplayTrialsCount ?? 0;
        const replayWinDelta = replayResult?.VerificationResult?.ReplayWinDelta ?? null;
        const combinedReviewCostUSD =
            Math.round(((batchResult.TotalCostUSD ?? 0) + (replayResult?.TotalCostUSD ?? 0)) * 1_000_000) / 1_000_000;
        const combinedStoppedAtCostCap =
            batchResult.StoppedAtCostCap === true || replayResult?.StoppedAtCostCap === true;

        this.writeReviewOutputs(params, {
            ReviewCompleted: !batchResult.StoppedForUnknownCost,
            ReviewBlocked: batchResult.StoppedForUnknownCost === true,
            ReviewPartialFailure: hasPartialFailure,
            ReviewExecuted: true,
            ReviewSkipped: false,
            ReviewCostUSD: combinedReviewCostUSD,
            ReviewStoppedAtCostCap: combinedStoppedAtCostCap,
            ReviewedCount: batchResult.ReviewedCount,
            AutoPromotedCount: batchResult.AutoPromotedCount,
            AutoPromotionErrorCount: autoPromotionErrorCount,
            PendingHumanReviewCount: pendingHumanReviewCount,
            AIReviewBacklogCount: batchResult.PendingRemainingCount,
            FailedReviewCount: batchResult.FailedCount,
            AttemptCapBacklogCount: attemptCapBacklogCount,
            SkippedReviewCount: batchResult.SkippedCount,
            NonGraphScopeCount: batchResult.NonGraphScopeCount,
            ReplayExecuted: Boolean(replayResult && !replayResult.Skipped),
            ReplaySkipped: Boolean(replayResult?.Skipped),
            ReplayTrialsCount: replayTrials,
            ReplayWinDelta: replayWinDelta,
        });

        if (batchResult.StoppedForUnknownCost) {
            return this.blockStep2(
                params,
                scope,
                'UNKNOWN_COST_STOP',
                `Proposal AI review stopped fail-closed due to unknown model cost (A2) after reviewing ${batchResult.ReviewedCount} proposal(s).`,
            );
        }

        // Privacy-safe message (Decision A50): aggregate counts ONLY.
        const safeMsg =
            `Proposal review stage processed ${batchResult.ReviewedCount} proposal(s) ` +
            `(${batchResult.AutoPromotedCount} auto-promoted, ${pendingHumanReviewCount} pending steward review, ` +
            `${batchResult.FailedCount} failed, ${autoPromotionErrorCount} auto-promotion error(s)).`;

        if (hasPartialFailure) {
            if (scope) {
                scope.State.Step2ErrorCode = 'PARTIAL_FAILURE';
                scope.State.Step2ErrorMessage = safeMsg;
            }
            return { Success: false, ResultCode: 'PARTIAL_FAILURE', Message: safeMsg };
        }
        return { Success: true, ResultCode: 'SUCCESS', Message: safeMsg };
    }

    private handleStep2Error(
        params: RunActionParams,
        scope: CanonLearningCycleWorkflowScopeFrame | null,
        err: unknown,
        abortSignal?: AbortSignal,
    ): ActionResultSimple {
        if (err instanceof LearningPromptExecutionError) {
            const unknownCost = err.HasUnknownCost || err.CostUSD === null;
            if (scope) {
                if (typeof err.CostUSD === 'number' && Number.isFinite(err.CostUSD) && err.CostUSD > 0) {
                    scope.State.CumulativeSpentUSD =
                        Math.round(((scope.State.CumulativeSpentUSD ?? 0) + err.CostUSD) * 1_000_000) / 1_000_000;
                }
                if (unknownCost) {
                    scope.State.StoppedForUnknownCost = true;
                }
            }
            if (unknownCost) {
                LogAndSanitizeStepError(
                    err,
                    'AgentLearningVerifyAndReviewProposalsAction',
                    'Proposal verification stage stopped fail-closed due to unknown model cost (A2)',
                );
                return this.blockStep2(
                    params,
                    scope,
                    'UNKNOWN_COST_STOP',
                    'Proposal verification stage stopped fail-closed due to unknown model cost (A2).',
                );
            }
        } else if (err instanceof CanonGovernanceError && scope) {
            if (typeof err.AccruedCostUSD === 'number' && err.AccruedCostUSD > 0) {
                scope.State.CumulativeSpentUSD =
                    Math.round(((scope.State.CumulativeSpentUSD ?? 0) + err.AccruedCostUSD) * 1_000_000) / 1_000_000;
            }
            // Astra R7-M11 / Opus R7-L1: Preserve unknown-cost flag independently on Step 2 cancellation/governance errors.
            if (err.HasUnknownCost === true) {
                scope.State.StoppedForUnknownCost = true;
            }
        }
        if (abortSignal?.aborted) {
            return this.blockStep2(params, scope, 'CANCELLED', 'Proposal verification stage cancelled by AbortSignal.');
        }
        const sanitized = LogAndSanitizeStepError(
            err,
            'AgentLearningVerifyAndReviewProposalsAction',
            'Proposal verification and AI review stage encountered a runtime error',
        );
        // M2: Branch strictly on typed CanonGovernanceError codes — never regex-match arbitrary strings.
        if (sanitized.GovernanceCode) {
            const blockCode = MapGovernanceErrorToWorkflowCode(sanitized.GovernanceCode);
            return this.blockStep2(params, scope, blockCode, sanitized.SafeMessage);
        }
        // Unclassified runtime error after auth validation: allow recovery edge to Step 3 while marking PARTIAL_FAILURE.
        SetGraphActionOutput(params, 'ReviewCompleted', false);
        SetGraphActionOutput(params, 'ReviewBlocked', false);
        SetGraphActionOutput(params, 'ReviewPartialFailure', true);
        if (scope) {
            scope.State.Step2ErrorCode = 'PARTIAL_FAILURE';
            scope.State.Step2ErrorMessage = sanitized.SafeMessage;
        }
        return { Success: false, ResultCode: 'ERROR', Message: sanitized.SafeMessage };
    }

    private skipStep2(
        params: RunActionParams,
        scope: CanonLearningCycleWorkflowScopeFrame | null,
        message: string,
    ): ActionResultSimple {
        if (scope) {
            scope.State.ReviewSkipped = true;
        }
        this.writeReviewOutputs(params, {
            ReviewCompleted: true,
            ReviewBlocked: false,
            ReviewPartialFailure: false,
            ReviewExecuted: false,
            ReviewSkipped: true,
            ReviewCostUSD: 0,
            ReviewStoppedAtCostCap: false,
            ReviewedCount: 0,
            AutoPromotedCount: 0,
            AutoPromotionErrorCount: 0,
            PendingHumanReviewCount: 0,
            AIReviewBacklogCount: 0,
            FailedReviewCount: 0,
            AttemptCapBacklogCount: 0,
            SkippedReviewCount: 0,
            NonGraphScopeCount: 0,
            ReplayExecuted: false,
            ReplaySkipped: false,
            ReplayTrialsCount: 0,
            ReplayWinDelta: null,
        });
        return { Success: true, ResultCode: 'SKIPPED', Message: message };
    }

    private blockStep2(
        params: RunActionParams,
        scope: CanonLearningCycleWorkflowScopeFrame | null,
        code: CanonLearningCycleWorkflowErrorCode,
        message: string,
    ): ActionResultSimple {
        SetGraphActionOutput(params, 'ReviewCompleted', false);
        SetGraphActionOutput(params, 'ReviewBlocked', true);
        SetGraphActionOutput(params, 'ReviewPartialFailure', false);
        if (scope) {
            scope.State.Step2Blocked = true;
            if (!scope.State.Step2ErrorCode) {
                scope.State.Step2ErrorCode = code;
                scope.State.Step2ErrorMessage = message;
            }
        }
        return {
            Success: false,
            ResultCode: code === 'WORKFLOW_EXECUTION_FAILED' ? 'ERROR' : code,
            Message: message,
        };
    }

    private writeReviewOutputs(
        params: RunActionParams,
        outputs: {
            readonly ReviewCompleted: boolean;
            readonly ReviewBlocked: boolean;
            readonly ReviewPartialFailure: boolean;
            readonly ReviewExecuted: boolean;
            readonly ReviewSkipped: boolean;
            readonly ReviewCostUSD: number;
            readonly ReviewStoppedAtCostCap: boolean;
            readonly ReviewedCount: number;
            readonly AutoPromotedCount: number;
            readonly AutoPromotionErrorCount: number;
            readonly PendingHumanReviewCount: number;
            readonly AIReviewBacklogCount: number;
            readonly FailedReviewCount: number;
            readonly AttemptCapBacklogCount: number;
            readonly SkippedReviewCount: number;
            readonly NonGraphScopeCount: number;
            readonly ReplayExecuted: boolean;
            readonly ReplaySkipped: boolean;
            readonly ReplayTrialsCount: number;
            readonly ReplayWinDelta: number | null;
        },
    ): void {
        SetGraphActionOutput(params, 'ReviewCompleted', outputs.ReviewCompleted);
        SetGraphActionOutput(params, 'ReviewBlocked', outputs.ReviewBlocked);
        SetGraphActionOutput(params, 'ReviewPartialFailure', outputs.ReviewPartialFailure);
        SetGraphActionOutput(params, 'ReviewExecuted', outputs.ReviewExecuted);
        SetGraphActionOutput(params, 'ReviewSkipped', outputs.ReviewSkipped);
        SetGraphActionOutput(params, 'ReviewCostUSD', outputs.ReviewCostUSD);
        SetGraphActionOutput(params, 'ReviewStoppedAtCostCap', outputs.ReviewStoppedAtCostCap);
        SetGraphActionOutput(params, 'ReviewedCount', outputs.ReviewedCount);
        SetGraphActionOutput(params, 'AutoPromotedCount', outputs.AutoPromotedCount);
        SetGraphActionOutput(params, 'AutoPromotionErrorCount', outputs.AutoPromotionErrorCount);
        SetGraphActionOutput(params, 'PendingHumanReviewCount', outputs.PendingHumanReviewCount);
        SetGraphActionOutput(params, 'AIReviewBacklogCount', outputs.AIReviewBacklogCount);
        SetGraphActionOutput(params, 'FailedReviewCount', outputs.FailedReviewCount);
        SetGraphActionOutput(params, 'AttemptCapBacklogCount', outputs.AttemptCapBacklogCount);
        SetGraphActionOutput(params, 'SkippedReviewCount', outputs.SkippedReviewCount);
        SetGraphActionOutput(params, 'NonGraphScopeCount', outputs.NonGraphScopeCount);
        SetGraphActionOutput(params, 'ReplayExecuted', outputs.ReplayExecuted);
        SetGraphActionOutput(params, 'ReplaySkipped', outputs.ReplaySkipped);
        SetGraphActionOutput(params, 'ReplayTrialsCount', outputs.ReplayTrialsCount);
        SetGraphActionOutput(params, 'ReplayWinDelta', outputs.ReplayWinDelta);
    }
}

// ── Step 3: Process Provisional Expiry ──────────────────────────────────────────────────────

/**
 * Step 3 of `Agent Learning: Canon Cycle Workflow`: scans expired D28 Provisional concepts and
 * edges across authorized graphs and raises ratification proposals via
 * {@link RunCanonProposalReviewBatch} (`RunAIReview: false, RunProvisionalExpiry: true`),
 * skipping cleanly during `DryRun` (H2) and refusing on prior-stage hard blocks (M3).
 */
@RegisterClass(BaseAction, AGENT_LEARNING_CYCLE_ACTION_NAMES.ProcessProvisionalExpiry)
export class AgentLearningProcessProvisionalExpiryAction extends BaseAction {
    public static readonly AuthorizesCaller = true;
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const ctx = resolveActionContext(params, AGENT_LEARNING_CYCLE_ACTION_NAMES.ProcessProvisionalExpiry);
        if ('ErrorResult' in ctx) {
            return ctx.ErrorResult;
        }
        const { User: user, Provider: provider } = ctx;
        const scope = resolveMatchingWorkflowScope(user);
        const abortSignal = CombineAbortSignals(params.AbortSignal, scope?.AbortSignal);

        if (abortSignal?.aborted) {
            return this.blockStep3(params, scope, 'CANCELLED', 'Provisional expiry sweep cancelled by AbortSignal.');
        }

        // M3: Refuse to execute if Step 0, Step 1, or Step 2 hard-blocked.
        const priorBlock = resolvePriorHardBlock(scope, 'step2');
        if (priorBlock) {
            return this.blockStep3(params, scope, 'PRIOR_STAGE_BLOCKED', priorBlock.Message);
        }

        const effectiveDryRun = scope?.Flags.DryRun === true || GetGraphActionBoolean(params, 'DryRun', false);
        if (effectiveDryRun) {
            return this.skipStep3(
                params,
                scope,
                'Provisional expiry sweep skipped during DryRun (no durable writes permitted).',
            );
        }

        // M3 & M6: Preserve Decision A64 scope flag as an immutable upper bound if a custom Flow
        // omits or overrides RunProvisionalExpiry.
        const runProvisionalExpiry =
            scope !== null && scope.Flags.RunProvisionalExpiry === false
                ? false
                : hasExplicitParam(params, 'RunProvisionalExpiry')
                  ? GetGraphActionBoolean(params, 'RunProvisionalExpiry', true)
                  : scope?.Flags.RunProvisionalExpiry ?? true;
        if (!runProvisionalExpiry) {
            return this.skipStep3(params, scope, 'Provisional expiry sweep skipped (RunProvisionalExpiry = false).');
        }

        const graphName = scope
            ? scope.AuthorizedTargets.GraphName
            : (GetGraphActionString(params, 'GraphName') ?? null);

        try {
            const graphResolution = await this.ResolveAuthorizedGraphIds(graphName, user, provider);
            if ('ErrorMessage' in graphResolution) {
                return this.blockStep3(params, scope, 'GRAPH_NOT_FOUND', graphResolution.ErrorMessage);
            }
            const resolvedGraphIds = graphResolution.NoActiveGraphsInDeployment ? [] : graphResolution.GraphIDs;
            if (resolvedGraphIds.length > 0) {
                mergeAuthorizedGraphIds(scope, resolvedGraphIds);
            }

            // Opus R13-M4 / Astra R13-M9: Always run provisional expiry sweep even when there are
            // zero active Canon graphs so graphless Provisional notes still enter D28 ratification.
            const batchResult = await this.RunProvisionalExpiryBatch({
                GraphIDs: resolvedGraphIds,
                RunAIReview: false,
                RunProvisionalExpiry: true,
                AutoPromote: false,
                ContextUser: user,
                Provider: provider,
                AbortSignal: abortSignal,
            });

            return this.buildExpiryResult(params, scope, resolvedGraphIds.length, batchResult);
        } catch (err: unknown) {
            return this.handleStep3Error(params, scope, err, abortSignal);
        }
    }

    /** Overrideable hook resolving authorized graphs under caller's `Use` (`Execute`) permission. */
    protected async ResolveAuthorizedGraphIds(
        graphName: string | null,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<
        | { readonly GraphIDs: string[]; readonly NoActiveGraphsInDeployment?: boolean }
        | { readonly ErrorMessage: string }
    > {
        return ResolveAuthorizedGraphsForCaller(graphName, contextUser, provider);
    }

    /** Overrideable hook delegating to {@link RunCanonProposalReviewBatch} in expiry-only mode. */
    protected async RunProvisionalExpiryBatch(
        params: RunCanonProposalReviewBatchParams,
    ): Promise<RunCanonProposalReviewBatchResult> {
        return RunCanonProposalReviewBatch(params);
    }

    private buildExpiryResult(
        params: RunActionParams,
        scope: CanonLearningCycleWorkflowScopeFrame | null,
        graphCount: number,
        batchResult: RunCanonProposalReviewBatchResult,
    ): ActionResultSimple {
        if (scope) {
            scope.State.ExpiryBatchResult = batchResult;
            scope.State.ExpirySkipped = false;
        }
        const raisedCount = batchResult.ExpiredProvisionalResults.reduce(
            (sum, r) => sum + r.RaisedProposalIDs.length,
            0,
        );
        const errorCount = batchResult.ExpiryErrors.length;
        const hasPartialFailure = errorCount > 0;

        this.writeExpiryOutputs(params, {
            ExpiryCompleted: true,
            ExpiryBlocked: false,
            ExpiryPartialFailure: hasPartialFailure,
            ExpiryExecuted: true,
            ExpirySkipped: false,
            ExpiredProvisionalRaisedCount: raisedCount,
            ExpiryErrorCount: errorCount,
        });

        const safeMsg =
            `Provisional expiry sweep raised ${raisedCount} ratification request(s) ` +
            `across ${graphCount} graph(s)` +
            (errorCount > 0 ? ` (${errorCount} expiry error(s)).` : '.');

        if (hasPartialFailure) {
            if (scope) {
                scope.State.Step3ErrorCode = 'PARTIAL_FAILURE';
                scope.State.Step3ErrorMessage = safeMsg;
            }
            return { Success: false, ResultCode: 'PARTIAL_FAILURE', Message: safeMsg };
        }
        return { Success: true, ResultCode: 'SUCCESS', Message: safeMsg };
    }

    private handleStep3Error(
        params: RunActionParams,
        scope: CanonLearningCycleWorkflowScopeFrame | null,
        err: unknown,
        abortSignal?: AbortSignal,
    ): ActionResultSimple {
        if (abortSignal?.aborted) {
            return this.blockStep3(params, scope, 'CANCELLED', 'Provisional expiry sweep cancelled by AbortSignal.');
        }
        const sanitized = LogAndSanitizeStepError(
            err,
            'AgentLearningProcessProvisionalExpiryAction',
            'Provisional expiry sweep encountered a runtime error',
        );
        if (sanitized.GovernanceCode) {
            const blockCode = MapGovernanceErrorToWorkflowCode(sanitized.GovernanceCode);
            return this.blockStep3(params, scope, blockCode, sanitized.SafeMessage);
        }
        SetGraphActionOutput(params, 'ExpiryCompleted', false);
        SetGraphActionOutput(params, 'ExpiryBlocked', false);
        SetGraphActionOutput(params, 'ExpiryPartialFailure', true);
        if (scope) {
            scope.State.Step3ErrorCode = 'PARTIAL_FAILURE';
            scope.State.Step3ErrorMessage = sanitized.SafeMessage;
        }
        return { Success: false, ResultCode: 'ERROR', Message: sanitized.SafeMessage };
    }

    private skipStep3(
        params: RunActionParams,
        scope: CanonLearningCycleWorkflowScopeFrame | null,
        message: string,
    ): ActionResultSimple {
        if (scope) {
            scope.State.ExpirySkipped = true;
        }
        this.writeExpiryOutputs(params, {
            ExpiryCompleted: true,
            ExpiryBlocked: false,
            ExpiryPartialFailure: false,
            ExpiryExecuted: false,
            ExpirySkipped: true,
            ExpiredProvisionalRaisedCount: 0,
            ExpiryErrorCount: 0,
        });
        return { Success: true, ResultCode: 'SKIPPED', Message: message };
    }

    private blockStep3(
        params: RunActionParams,
        scope: CanonLearningCycleWorkflowScopeFrame | null,
        code: CanonLearningCycleWorkflowErrorCode,
        message: string,
    ): ActionResultSimple {
        SetGraphActionOutput(params, 'ExpiryCompleted', false);
        SetGraphActionOutput(params, 'ExpiryBlocked', true);
        SetGraphActionOutput(params, 'ExpiryPartialFailure', false);
        if (scope) {
            scope.State.Step3Blocked = true;
            if (!scope.State.Step3ErrorCode) {
                scope.State.Step3ErrorCode = code;
                scope.State.Step3ErrorMessage = message;
            }
        }
        return {
            Success: false,
            ResultCode: code === 'WORKFLOW_EXECUTION_FAILED' ? 'ERROR' : code,
            Message: message,
        };
    }

    private writeExpiryOutputs(
        params: RunActionParams,
        outputs: {
            readonly ExpiryCompleted: boolean;
            readonly ExpiryBlocked: boolean;
            readonly ExpiryPartialFailure: boolean;
            readonly ExpiryExecuted: boolean;
            readonly ExpirySkipped: boolean;
            readonly ExpiredProvisionalRaisedCount: number;
            readonly ExpiryErrorCount: number;
        },
    ): void {
        SetGraphActionOutput(params, 'ExpiryCompleted', outputs.ExpiryCompleted);
        SetGraphActionOutput(params, 'ExpiryBlocked', outputs.ExpiryBlocked);
        SetGraphActionOutput(params, 'ExpiryPartialFailure', outputs.ExpiryPartialFailure);
        SetGraphActionOutput(params, 'ExpiryExecuted', outputs.ExpiryExecuted);
        SetGraphActionOutput(params, 'ExpirySkipped', outputs.ExpirySkipped);
        SetGraphActionOutput(params, 'ExpiredProvisionalRaisedCount', outputs.ExpiredProvisionalRaisedCount);
        SetGraphActionOutput(params, 'ExpiryErrorCount', outputs.ExpiryErrorCount);
    }
}

// ── Step 4: Finalize Learning Cycle ─────────────────────────────────────────────────────────

/**
 * Step 4 of `Agent Learning: Canon Cycle Workflow`: authoritatively aggregates stage counts and
 * error/hard-block flags from server-scoped runtime state (or lean payload counts when a custom
 * workflow replaces earlier steps), writes `ScopeState.FinalOutcome`, and computes `NeedsStewardReview`.
 */
@RegisterClass(BaseAction, AGENT_LEARNING_CYCLE_ACTION_NAMES.FinalizeLearningCycle)
export class AgentLearningFinalizeCycleAction extends BaseAction {
    public static readonly AuthorizesCaller = true;
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const ctx = resolveActionContext(params, AGENT_LEARNING_CYCLE_ACTION_NAMES.FinalizeLearningCycle);
        if ('ErrorResult' in ctx) {
            return ctx.ErrorResult;
        }
        const { User: user, Provider: provider } = ctx;
        const scope = resolveMatchingWorkflowScope(user);
        const abortSignal = CombineAbortSignals(params.AbortSignal, scope?.AbortSignal);

        if (abortSignal?.aborted) {
            return {
                Success: false,
                ResultCode: 'CANCELLED',
                Message: 'Learning cycle finalization cancelled by AbortSignal.',
            };
        }

        try {
            const finalOutcome = this.BuildFinalOutcome(params, scope, user, provider);
            if (scope) {
                scope.State.FinalOutcome = finalOutcome;
            }
            this.writeFinalizeOutputs(params, finalOutcome);

            if (finalOutcome.BlockedByCode) {
                return {
                    Success: false,
                    ResultCode: finalOutcome.BlockedByCode === 'WORKFLOW_EXECUTION_FAILED' ? 'ERROR' : finalOutcome.BlockedByCode,
                    Message: finalOutcome.Errors[0] ?? 'Agent Learning cycle halted due to a prior stage block.',
                };
            }

            const s = finalOutcome.Summary;
            return {
                Success: true,
                ResultCode: 'SUCCESS',
                Message:
                    `Finalized Agent Learning cycle: ${s.ProposalsGenerated} generated, ` +
                    `${s.ReviewedCount} reviewed (${s.AutoPromotedCount} auto-promoted, ` +
                    `${s.PendingHumanReviewCount} pending steward review), ` +
                    `${s.ExpiredProvisionalRaisedCount} expired provisional(s) raised` +
                    (finalOutcome.PartialFailure ? ' (with partial stage errors).' : '.'),
            };
        } catch (err: unknown) {
            const sanitized = LogAndSanitizeStepError(
                err,
                'AgentLearningFinalizeCycleAction',
                'Learning cycle finalization encountered an unexpected error',
            );
            if (scope) {
                scope.State.Step4ErrorMessage = sanitized.SafeMessage;
            }
            SetGraphActionOutput(params, 'CycleFinalized', false);
            return { Success: false, ResultCode: 'ERROR', Message: sanitized.SafeMessage };
        }
    }

    /** Overrideable pure aggregation hook computing the privacy-safe {@link CanonLearningCycleWorkflowFinalOutcome}. */
    protected BuildFinalOutcome(
        params: RunActionParams,
        scope: CanonLearningCycleWorkflowScopeFrame | null,
        _contextUser: UserInfo,
        _provider: IMetadataProvider,
    ): CanonLearningCycleWorkflowFinalOutcome {
        const memoryMetrics = this.extractMemoryMetrics(params, scope);
        const dreamingMetrics = this.extractDreamingMetrics(params, scope);
        const reviewMetrics = this.extractReviewMetrics(params, scope);
        const expiryMetrics = this.extractExpiryMetrics(params, scope);
        const errorAnalysis = this.analyzeStageErrors(params, scope, reviewMetrics, expiryMetrics);

        const stewardReasons = this.collectStewardReasons(dreamingMetrics, reviewMetrics, expiryMetrics, errorAnalysis);
        const needsStewardReview = stewardReasons.length > 0;
        const triggerSource =
            scope?.TriggerSource ?? normalizeTriggerSource(GetGraphActionString(params, 'TriggerSource'));
        const dryRun = scope?.Flags.DryRun === true || GetGraphActionBoolean(params, 'DryRun', false);

        const totalCostUSD =
            scope?.State.CumulativeSpentUSD !== undefined
                ? scope.State.CumulativeSpentUSD
                : Math.round((dreamingMetrics.DreamingCostUSD + reviewMetrics.ReviewCostUSD) * 1_000_000) / 1_000_000;
        const stoppedAtCostCap = dreamingMetrics.StoppedAtCostCap || reviewMetrics.ReviewStoppedAtCostCap;

        const summary: CanonLearningCycleStageSummary = {
            TriggerSource: triggerSource,
            DryRun: dryRun,
            ...memoryMetrics,
            ...dreamingMetrics,
            TotalCostUSD: totalCostUSD,
            StoppedAtCostCap: stoppedAtCostCap,
            ResetProposalID: scope?.State.ResetProposalID ?? null,
            ...reviewMetrics,
            ...expiryMetrics,
            AuthorizedGraphIDs: [...(scope?.State.AuthorizedGraphIDs ?? [])],
            NeedsStewardReview: needsStewardReview,
            StewardReasons: stewardReasons,
        };

        return {
            Success: !errorAnalysis.BlockedByCode && !errorAnalysis.PartialFailure,
            PartialFailure: !errorAnalysis.BlockedByCode && errorAnalysis.PartialFailure,
            BlockedByCode: errorAnalysis.BlockedByCode,
            NeedsStewardReview: needsStewardReview,
            Summary: summary,
            Errors: errorAnalysis.Errors,
        };
    }

    private extractMemoryMetrics(
        params: RunActionParams,
        scope: CanonLearningCycleWorkflowScopeFrame | null,
    ) {
        const memoryExecuted =
            scope?.State.MemoryExecuted ?? GetGraphActionBoolean(params, 'MemoryExecuted', false);
        return {
            MemoryExecuted: memoryExecuted,
            MemorySkipped:
                scope?.State.MemorySkipped ?? GetGraphActionBoolean(params, 'MemorySkipped', !memoryExecuted),
            MemoryManagerRunID:
                scope?.State.MemoryManagerRunID ?? (GetGraphActionString(params, 'MemoryManagerRunID') ?? null),
        };
    }

    private extractDreamingMetrics(
        params: RunActionParams,
        scope: CanonLearningCycleWorkflowScopeFrame | null,
    ) {
        const dreaming = scope?.State.DreamingResult;
        const dreamingExecuted = dreaming ? dreaming.Executed : GetGraphActionBoolean(params, 'DreamingExecuted', false);
        const learningCycleId = dreaming?.LearningCycleID ?? (GetGraphActionString(params, 'LearningCycleID') ?? null);
        const learningCycleIds =
            dreaming?.LearningCycleIDs && dreaming.LearningCycleIDs.length > 0
                ? [...dreaming.LearningCycleIDs]
                : learningCycleId
                  ? [learningCycleId]
                  : [];
        return {
            DreamingExecuted: dreamingExecuted,
            DreamingSkipped: dreaming
                ? !dreaming.Executed
                : scope?.State.DreamingSkipped ?? GetGraphActionBoolean(params, 'DreamingSkipped', !dreamingExecuted),
            LearningCycleID: learningCycleId,
            LearningCycleIDs: learningCycleIds,
            SamplesProcessed: dreaming ? dreaming.SamplesProcessed : GetGraphActionNumber(params, 'SamplesProcessed', 0),
            ProposalsGenerated: dreaming
                ? dreaming.ProposalsGenerated
                : GetGraphActionNumber(params, 'ProposalsGenerated', 0),
            ProposalsAwaitingApproval: dreaming
                ? (dreaming.ProposalsAwaitingApproval ?? 0)
                : GetGraphActionNumber(params, 'ProposalsAwaitingApproval', 0),
            ProposalsFilteredOut: dreaming
                ? dreaming.ProposalsFilteredOut
                : GetGraphActionNumber(params, 'ProposalsFilteredOut', 0),
            DreamingCostUSD: dreaming ? dreaming.TotalCostUSD : GetGraphActionNumber(params, 'DreamingCostUSD', 0),
            StoppedAtCostCap: dreaming
                ? dreaming.StoppedAtCostCap
                : GetGraphActionBoolean(params, 'StoppedAtCostCap', false),
        };
    }

    private extractReviewMetrics(
        params: RunActionParams,
        scope: CanonLearningCycleWorkflowScopeFrame | null,
    ) {
        const review = scope?.State.ReviewBatchResult;
        const replay = scope?.State.ReplayVerificationResult;
        const reviewExecuted = review ? true : GetGraphActionBoolean(params, 'ReviewExecuted', false);
        return {
            ReplayExecuted: replay ? !replay.Skipped : GetGraphActionBoolean(params, 'ReplayExecuted', false),
            ReplaySkipped: replay ? replay.Skipped : GetGraphActionBoolean(params, 'ReplaySkipped', false),
            ReplayTrialsCount: replay
                ? replay.VerificationResult?.ReplayTrialsCount ?? 0
                : GetGraphActionNumber(params, 'ReplayTrialsCount', 0),
            ReplayWinDelta: replay
                ? replay.VerificationResult?.ReplayWinDelta ?? null
                : getOptionalFiniteNumber(params, 'ReplayWinDelta') ?? null,
            ReviewExecuted: reviewExecuted,
            ReviewSkipped: review
                ? false
                : scope?.State.ReviewSkipped ?? GetGraphActionBoolean(params, 'ReviewSkipped', !reviewExecuted),
            ReviewCostUSD:
                review || replay
                    ? Math.round(((review?.TotalCostUSD ?? 0) + (replay?.TotalCostUSD ?? 0)) * 1_000_000) / 1_000_000
                    : GetGraphActionNumber(params, 'ReviewCostUSD', 0),
            ReviewStoppedAtCostCap:
                review || replay
                    ? review?.StoppedAtCostCap === true || replay?.StoppedAtCostCap === true
                    : GetGraphActionBoolean(params, 'ReviewStoppedAtCostCap', false),
            ReviewedCount: review ? review.ReviewedCount : GetGraphActionNumber(params, 'ReviewedCount', 0),
            AutoPromotedCount: review ? review.AutoPromotedCount : GetGraphActionNumber(params, 'AutoPromotedCount', 0),
            AutoPromotionErrorCount: review
                ? computeAutoPromotionErrorCount(review)
                : GetGraphActionNumber(params, 'AutoPromotionErrorCount', 0),
            PendingHumanReviewCount: review
                ? computePendingHumanReviewCount(review)
                : GetGraphActionNumber(params, 'PendingHumanReviewCount', 0),
            AIReviewBacklogCount: review
                ? review.PendingRemainingCount
                : GetGraphActionNumber(params, 'AIReviewBacklogCount', 0),
            FailedReviewCount: review ? review.FailedCount : GetGraphActionNumber(params, 'FailedReviewCount', 0),
            AttemptCapBacklogCount: review
                ? review.FailedReviewCount
                : GetGraphActionNumber(params, 'AttemptCapBacklogCount', 0),
            SkippedReviewCount: review ? review.SkippedCount : GetGraphActionNumber(params, 'SkippedReviewCount', 0),
            NonGraphScopeCount: review
                ? review.NonGraphScopeCount
                : GetGraphActionNumber(params, 'NonGraphScopeCount', 0),
        };
    }

    private extractExpiryMetrics(
        params: RunActionParams,
        scope: CanonLearningCycleWorkflowScopeFrame | null,
    ) {
        const expiry = scope?.State.ExpiryBatchResult;
        const expiryExecuted = expiry ? true : GetGraphActionBoolean(params, 'ExpiryExecuted', false);
        return {
            ExpiryExecuted: expiryExecuted,
            ExpirySkipped: expiry
                ? false
                : scope?.State.ExpirySkipped ?? GetGraphActionBoolean(params, 'ExpirySkipped', !expiryExecuted),
            ExpiredProvisionalRaisedCount: expiry
                ? expiry.ExpiredProvisionalResults.reduce((sum, r) => sum + r.RaisedProposalIDs.length, 0)
                : GetGraphActionNumber(params, 'ExpiredProvisionalRaisedCount', 0),
            ExpiryErrorCount: expiry ? expiry.ExpiryErrors.length : GetGraphActionNumber(params, 'ExpiryErrorCount', 0),
        };
    }

    private analyzeStageErrors(
        params: RunActionParams,
        scope: CanonLearningCycleWorkflowScopeFrame | null,
        reviewMetrics: { readonly FailedReviewCount: number },
        expiryMetrics: { readonly ExpiryErrorCount: number },
    ): {
        readonly BlockedByCode?: CanonLearningCycleWorkflowErrorCode;
        readonly PartialFailure: boolean;
        readonly Errors: string[];
    } {
        const state = scope?.State;
        const errors: string[] = [];

        // M3: Surface any Step 0/1/2/3 hard block directly so custom Flows cannot mask it.
        const step1HardBlocked =
            state?.Step1Blocked !== false &&
            Boolean(state?.Step1ErrorCode) &&
            state?.Step1ErrorCode !== 'PARTIAL_FAILURE';
        const hardBlock =
            state?.Step0Blocked && state.Step0ErrorCode
                ? { Code: state.Step0ErrorCode, Message: state.Step0ErrorMessage || 'Memory synchronization blocked.' }
                : step1HardBlocked && state?.Step1ErrorCode
                  ? { Code: state.Step1ErrorCode, Message: state.Step1ErrorMessage || 'Dreaming stage halted.' }
                  : state?.Step2Blocked && state.Step2ErrorCode
                    ? { Code: state.Step2ErrorCode, Message: state.Step2ErrorMessage || 'Review stage blocked.' }
                    : state?.Step3Blocked && state.Step3ErrorCode
                      ? { Code: state.Step3ErrorCode, Message: state.Step3ErrorMessage || 'Expiry stage blocked.' }
                      : null;
        if (hardBlock) {
            errors.push(hardBlock.Message);
            return { BlockedByCode: hardBlock.Code, PartialFailure: false, Errors: errors };
        }

        const memoryPartialFlag = GetGraphActionBoolean(params, 'MemoryPartialFailure', false);
        const runMemoryRequested = GetGraphActionBoolean(params, 'RunMemoryConsolidation', false);
        const unexpectedStep0Failure =
            state?.MemoryExecuted !== true &&
            state?.MemorySkipped !== true &&
            runMemoryRequested &&
            getOptionalBoolean(params, 'MemoryCompleted') !== true;
        if (state?.Step0ErrorMessage) {
            errors.push(state.Step0ErrorMessage);
        } else if (memoryPartialFlag || unexpectedStep0Failure) {
            errors.push('Memory synchronization stage did not complete cleanly.');
        }

        const dreamingPartialFlag = GetGraphActionBoolean(params, 'DreamingPartialFailure', false);
        const runDreamingRequested = GetGraphActionBoolean(params, 'RunDreaming', false);
        const unexpectedStep1Failure =
            !state?.DreamingResult &&
            !state?.DreamingSkipped &&
            runDreamingRequested &&
            getOptionalBoolean(params, 'DreamingCompleted') !== true;
        if (state?.Step1ErrorMessage) {
            errors.push(state.Step1ErrorMessage);
        } else if (dreamingPartialFlag || unexpectedStep1Failure) {
            errors.push('Dreaming stage did not complete cleanly.');
        }

        const runAIReviewRequested = GetGraphActionBoolean(params, 'RunAIReview', false);
        const runReplayRequested = GetGraphActionBoolean(params, 'RunCounterfactualReplay', false);
        const runExpiryRequested = GetGraphActionBoolean(params, 'RunProvisionalExpiry', false);
        const reviewPartialFlag = GetGraphActionBoolean(params, 'ReviewPartialFailure', false);
        const expiryPartialFlag = GetGraphActionBoolean(params, 'ExpiryPartialFailure', false);
        const unexpectedStep2Failure =
            !state?.ReviewBatchResult &&
            !state?.ReplayVerificationResult &&
            !state?.ReviewSkipped &&
            (runAIReviewRequested || runReplayRequested) &&
            getOptionalBoolean(params, 'ReviewCompleted') !== true;
        const unexpectedStep3Failure =
            !state?.ExpiryBatchResult &&
            !state?.ExpirySkipped &&
            runExpiryRequested &&
            getOptionalBoolean(params, 'ExpiryCompleted') !== true;

        if (state?.Step2ErrorMessage) {
            errors.push(state.Step2ErrorMessage);
        } else if (reviewMetrics.FailedReviewCount > 0 || reviewPartialFlag || unexpectedStep2Failure) {
            errors.push(
                reviewMetrics.FailedReviewCount > 0
                    ? `Proposal AI review stage reported ${reviewMetrics.FailedReviewCount} failed review(s).`
                    : 'Proposal verification and AI review stage did not complete cleanly.',
            );
        }
        if (state?.Step3ErrorMessage) {
            errors.push(state.Step3ErrorMessage);
        } else if (expiryMetrics.ExpiryErrorCount > 0 || expiryPartialFlag || unexpectedStep3Failure) {
            errors.push(
                expiryMetrics.ExpiryErrorCount > 0
                    ? `Provisional expiry sweep reported ${expiryMetrics.ExpiryErrorCount} graph error(s).`
                    : 'Provisional expiry sweep did not complete cleanly.',
            );
        }

        const partialFailure =
            memoryPartialFlag ||
            unexpectedStep0Failure ||
            Boolean(state?.Step0ErrorMessage) ||
            dreamingPartialFlag ||
            unexpectedStep1Failure ||
            Boolean(state?.Step1ErrorMessage) ||
            reviewMetrics.FailedReviewCount > 0 ||
            expiryMetrics.ExpiryErrorCount > 0 ||
            reviewPartialFlag ||
            expiryPartialFlag ||
            unexpectedStep2Failure ||
            unexpectedStep3Failure ||
            Boolean(state?.Step2ErrorMessage) ||
            Boolean(state?.Step3ErrorMessage);

        return { PartialFailure: partialFailure, Errors: errors };
    }

    private collectStewardReasons(
        dreamingMetrics: { readonly ProposalsAwaitingApproval: number },
        reviewMetrics: {
            readonly PendingHumanReviewCount: number;
            readonly AIReviewBacklogCount: number;
            readonly NonGraphScopeCount: number;
            readonly AutoPromotionErrorCount: number;
            readonly AttemptCapBacklogCount: number;
        },
        expiryMetrics: { readonly ExpiredProvisionalRaisedCount: number },
        errorAnalysis: { readonly BlockedByCode?: CanonLearningCycleWorkflowErrorCode; readonly PartialFailure: boolean },
    ): CanonLearningCycleStewardReason[] {
        const reasons: CanonLearningCycleStewardReason[] = [];
        // Opus HIGH-4: Only alert stewards for actionable Awaiting Approval proposals (never un-settlable D61 Draft rows).
        if (dreamingMetrics.ProposalsAwaitingApproval > 0) {
            reasons.push('NewProposalsGenerated');
        }
        if (reviewMetrics.PendingHumanReviewCount > 0) {
            reasons.push('PendingHumanReview');
        }
        if (reviewMetrics.AIReviewBacklogCount > 0) {
            reasons.push('AIReviewBacklog');
        }
        // M8: Notify stewards when non-graph proposals are awaiting review outside graph scope.
        if (reviewMetrics.NonGraphScopeCount > 0) {
            reasons.push('NonGraphPendingReview');
        }
        if (expiryMetrics.ExpiredProvisionalRaisedCount > 0) {
            reasons.push('ExpiredProvisional');
        }
        if (reviewMetrics.AutoPromotionErrorCount > 0) {
            reasons.push('AutoPromotionErrors');
        }
        if (reviewMetrics.AttemptCapBacklogCount > 0) {
            reasons.push('AttemptCapBacklog');
        }
        if (errorAnalysis.PartialFailure || Boolean(errorAnalysis.BlockedByCode)) {
            reasons.push('StageErrors');
        }
        return reasons;
    }

    private writeFinalizeOutputs(
        params: RunActionParams,
        finalOutcome: CanonLearningCycleWorkflowFinalOutcome,
    ): void {
        SetGraphActionOutput(params, 'CycleFinalized', !finalOutcome.BlockedByCode);
        SetGraphActionOutput(params, 'NeedsStewardReview', finalOutcome.NeedsStewardReview);
        SetGraphActionOutput(params, 'HasPartialErrors', finalOutcome.PartialFailure);
        SetGraphActionOutput(params, 'TotalAutoPromoted', finalOutcome.Summary.AutoPromotedCount);
        SetGraphActionOutput(params, 'TotalPendingStewardReview', finalOutcome.Summary.PendingHumanReviewCount);
        SetGraphActionOutput(
            params,
            'TotalExpiredProvisionalRaised',
            finalOutcome.Summary.ExpiredProvisionalRaisedCount,
        );
        SetGraphActionOutput(params, 'TotalCostUSD', finalOutcome.Summary.TotalCostUSD);
        SetGraphActionOutput(params, 'CycleSummary', finalOutcome.Summary);
    }
}

// ── Step 5: Notify Steward Queue (Extensible Conditional Hook) ──────────────────────────────

/**
 * Step 5 of `Agent Learning: Canon Cycle Workflow`: extensible conditional steward notification
 * hook invoked ONLY when `CycleFinalized === true && NeedsStewardReview === true && DryRun !== true`.
 *
 * The default implementation emits privacy-safe operational telemetry (`Notified: false` per L1
 * because no external alert channel is configured out of the box). Deployments can subclass at
 * priority 2 (`@RegisterClass(BaseAction, 'Agent Learning: Notify Steward Queue', 2)`) or swap
 * Step 5 visually in Workflow Studio to post to Slack, Teams, Tasks, or Inbox.
 */
@RegisterClass(BaseAction, AGENT_LEARNING_CYCLE_ACTION_NAMES.NotifyStewardQueue)
export class AgentLearningNotifyStewardQueueAction extends BaseAction {
    public static readonly AuthorizesCaller = true;
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const ctx = resolveActionContext(params, AGENT_LEARNING_CYCLE_ACTION_NAMES.NotifyStewardQueue);
        if ('ErrorResult' in ctx) {
            return ctx.ErrorResult;
        }
        const { User: user, Provider: provider } = ctx;
        const scope = resolveMatchingWorkflowScope(user);
        const abortSignal = CombineAbortSignals(params.AbortSignal, scope?.AbortSignal);

        if (abortSignal?.aborted) {
            return {
                Success: false,
                ResultCode: 'CANCELLED',
                Message: 'Steward notification hook cancelled by AbortSignal.',
            };
        }

        try {
            const summary = scope?.State.FinalOutcome?.Summary;
            const dryRun =
                scope?.Flags.DryRun === true ||
                (summary ? summary.DryRun : GetGraphActionBoolean(params, 'DryRun', false));
            if (dryRun) {
                const skippedOutcome: CanonLearningCycleStewardNotificationOutcome = {
                    Notified: false,
                    Channel: 'suppressed-dry-run',
                    Reasons: [],
                    PendingHumanReviewCount: 0,
                    ExpiredProvisionalRaisedCount: 0,
                    ErrorCount: 0,
                    Message: 'Steward notification suppressed during DryRun.',
                };
                if (scope) {
                    scope.State.StewardNotificationOutcome = skippedOutcome;
                }
                SetGraphActionOutput(params, 'StewardNotified', false);
                SetGraphActionOutput(params, 'NotificationSummary', skippedOutcome);
                return { Success: true, ResultCode: 'SKIPPED', Message: skippedOutcome.Message };
            }

            if (scope?.Flags.NotifyStewards === false) {
                const suppressedOutcome: CanonLearningCycleStewardNotificationOutcome = {
                    Notified: false,
                    Channel: 'suppressed-by-caller',
                    Reasons: [],
                    PendingHumanReviewCount: 0,
                    ExpiredProvisionalRaisedCount: 0,
                    ErrorCount: 0,
                    Message: 'Steward notification suppressed (NotifyStewards = false).',
                };
                if (scope) {
                    scope.State.StewardNotificationOutcome = suppressedOutcome;
                }
                SetGraphActionOutput(params, 'StewardNotified', false);
                SetGraphActionOutput(params, 'NotificationSummary', suppressedOutcome);
                return { Success: true, ResultCode: 'SKIPPED', Message: suppressedOutcome.Message };
            }

            const notificationContext = this.buildNotificationContext(params, scope);
            const rawOutcome = await this.NotifyStewards(notificationContext, user, provider);
            // H8: Sanitize subclass-returned channel, message, and fields before writing to outputs or logs.
            const outcome = SanitizeStewardNotificationOutcome(rawOutcome);
            if (scope) {
                scope.State.StewardNotificationOutcome = outcome;
            }
            SetGraphActionOutput(params, 'StewardNotified', outcome.Notified);
            SetGraphActionOutput(params, 'NotificationSummary', outcome);
            return { Success: true, ResultCode: 'SUCCESS', Message: outcome.Message };
        } catch (err: unknown) {
            // H1: Never leak secret webhook URLs or tokens from subclass errors into persisted logs.
            const sanitized = LogAndSanitizeStepError(
                err,
                'AgentLearningNotifyStewardQueueAction',
                'Steward notification hook encountered an error',
            );
            if (scope) {
                scope.State.Step5ErrorMessage = sanitized.SafeMessage;
            }
            SetGraphActionOutput(params, 'StewardNotified', false);
            return { Success: false, ResultCode: 'ERROR', Message: sanitized.SafeMessage };
        }
    }

    /**
     * Overrideable steward notification hook. Receives ONLY privacy-safe aggregate counts, IDs,
     * and reasons — never raw proposal claims or blind-sample verdicts.
     *
     * L1: The default telemetry-only implementation returns `Notified: false` because no external
     * delivery channel is configured; subclasses delivering to Slack/Teams/Email/Tasks return `true`.
     */
    protected async NotifyStewards(
        context: CanonLearningCycleStewardNotificationContext,
        _contextUser: UserInfo,
        _provider: IMetadataProvider,
    ): Promise<CanonLearningCycleStewardNotificationOutcome> {
        const errorCount =
            context.FailedReviewCount + context.ExpiryErrorCount + context.AutoPromotionErrorCount;
        const msg =
            `Canon Steward Review Queue (${context.TriggerSource}): ` +
            `${context.ProposalsAwaitingApproval ?? 0} new awaiting approval, ` +
            `${context.PendingHumanReviewCount} pending human review, ` +
            `${context.NonGraphScopeCount ?? 0} non-graph pending review, ` +
            `${context.AIReviewBacklogCount ?? 0} AI review backlog, ` +
            `${context.ExpiredProvisionalRaisedCount} expired provisional ratification(s), ` +
            `${context.AttemptCapBacklogCount} attempt-capped backlog item(s), ` +
            `${errorCount} stage/promotion error(s) [reasons: ${context.Reasons.join(', ') || 'none'}].`;
        LogStatus(`AgentLearningNotifyStewardQueueAction: ${msg}`);
        return {
            Notified: false,
            Channel: 'telemetry-default',
            Reasons: [...context.Reasons],
            PendingHumanReviewCount: context.PendingHumanReviewCount,
            ExpiredProvisionalRaisedCount: context.ExpiredProvisionalRaisedCount,
            ErrorCount: errorCount,
            Message: msg,
        };
    }

    private buildNotificationContext(
        params: RunActionParams,
        scope: CanonLearningCycleWorkflowScopeFrame | null,
    ): CanonLearningCycleStewardNotificationContext {
        const summary = scope?.State.FinalOutcome?.Summary;
        if (summary) {
            return {
                TriggerSource: summary.TriggerSource,
                DryRun: summary.DryRun,
                LearningCycleID: summary.LearningCycleID,
                GraphIDs: [...summary.AuthorizedGraphIDs],
                ProposalsGenerated: summary.ProposalsGenerated,
                ProposalsAwaitingApproval: summary.ProposalsAwaitingApproval,
                NonGraphScopeCount: summary.NonGraphScopeCount,
                AIReviewBacklogCount: summary.AIReviewBacklogCount,
                ReviewedCount: summary.ReviewedCount,
                AutoPromotedCount: summary.AutoPromotedCount,
                AutoPromotionErrorCount: summary.AutoPromotionErrorCount,
                PendingHumanReviewCount: summary.PendingHumanReviewCount,
                ExpiredProvisionalRaisedCount: summary.ExpiredProvisionalRaisedCount,
                FailedReviewCount: summary.FailedReviewCount,
                AttemptCapBacklogCount: summary.AttemptCapBacklogCount,
                ExpiryErrorCount: summary.ExpiryErrorCount,
                Reasons: [...summary.StewardReasons],
            };
        }

        const proposalsAwaitingApproval = GetGraphActionNumber(params, 'ProposalsAwaitingApproval', 0);
        const pendingHumanReviewCount = GetGraphActionNumber(params, 'PendingHumanReviewCount', 0);
        const nonGraphScopeCount = GetGraphActionNumber(params, 'NonGraphScopeCount', 0);
        const aiReviewBacklogCount = GetGraphActionNumber(params, 'AIReviewBacklogCount', 0);
        const expiredProvisionalRaisedCount = GetGraphActionNumber(params, 'ExpiredProvisionalRaisedCount', 0);
        const autoPromotionErrorCount = GetGraphActionNumber(params, 'AutoPromotionErrorCount', 0);
        const attemptCapBacklogCount = GetGraphActionNumber(params, 'AttemptCapBacklogCount', 0);
        const failedReviewCount = GetGraphActionNumber(params, 'FailedReviewCount', 0);
        const expiryErrorCount = GetGraphActionNumber(params, 'ExpiryErrorCount', 0);
        const reasons: CanonLearningCycleStewardReason[] = [];
        if (proposalsAwaitingApproval > 0) reasons.push('NewProposalsGenerated');
        if (pendingHumanReviewCount > 0) reasons.push('PendingHumanReview');
        if (aiReviewBacklogCount > 0) reasons.push('AIReviewBacklog');
        if (nonGraphScopeCount > 0) reasons.push('NonGraphPendingReview');
        if (expiredProvisionalRaisedCount > 0) reasons.push('ExpiredProvisional');
        if (autoPromotionErrorCount > 0) reasons.push('AutoPromotionErrors');
        if (attemptCapBacklogCount > 0) reasons.push('AttemptCapBacklog');
        if (failedReviewCount > 0 || expiryErrorCount > 0) reasons.push('StageErrors');

        return {
            TriggerSource: normalizeTriggerSource(GetGraphActionString(params, 'TriggerSource')),
            DryRun: GetGraphActionBoolean(params, 'DryRun', false),
            LearningCycleID: GetGraphActionString(params, 'LearningCycleID') ?? null,
            GraphIDs: [...(scope?.State.AuthorizedGraphIDs ?? [])],
            ProposalsGenerated: GetGraphActionNumber(params, 'ProposalsGenerated', 0),
            ProposalsAwaitingApproval: proposalsAwaitingApproval,
            NonGraphScopeCount: nonGraphScopeCount,
            AIReviewBacklogCount: aiReviewBacklogCount,
            ReviewedCount: GetGraphActionNumber(params, 'ReviewedCount', 0),
            AutoPromotedCount: GetGraphActionNumber(params, 'AutoPromotedCount', 0),
            AutoPromotionErrorCount: autoPromotionErrorCount,
            PendingHumanReviewCount: pendingHumanReviewCount,
            ExpiredProvisionalRaisedCount: expiredProvisionalRaisedCount,
            FailedReviewCount: failedReviewCount,
            AttemptCapBacklogCount: attemptCapBacklogCount,
            ExpiryErrorCount: expiryErrorCount,
            Reasons: reasons,
        };
    }
}

// ── Top-Level Orchestrator Action (`Run Agent Learning Cycle`) ──────────────────────────────

/** Result returned by {@link RunAgentLearningCycleAction}. */
export interface RunAgentLearningCycleActionResult extends ActionResultSimple {
    readonly WorkflowResult?: CanonLearningCycleWorkflowRunResult;
}

/**
 * Top-level orchestrator Action invoked on demand or by the `'Agent Learning: Canon Cycle Workflow'`
 * scheduled job (`ActionScheduledJobDriver`). Resolves the configured Flow workflow via
 * `AgentLearning.CycleWorkflow` (falling back to `'Agent Learning: Canon Cycle Workflow'`) and
 * runs it through {@link DefaultCanonLearningCycleWorkflowRunner}.
 */
@RegisterClass(BaseAction, AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle)
export class RunAgentLearningCycleAction extends BaseAction {
    public static readonly AuthorizesCaller = true;
    protected async InternalRunAction(params: RunActionParams): Promise<RunAgentLearningCycleActionResult> {
        const ctx = resolveActionContext(params, AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle);
        if ('ErrorResult' in ctx) {
            return ctx.ErrorResult;
        }
        const { User: user, Provider: provider } = ctx;

        if (params.AbortSignal?.aborted) {
            return {
                Success: false,
                ResultCode: 'CANCELLED',
                Message: 'Agent Learning Cycle workflow cancelled by AbortSignal before starting.',
            };
        }

        try {
            const scopedUserId = GetGraphActionString(params, 'UserID') ?? null;
            const requestForUserId = GetGraphActionString(params, 'RequestForUserID') ?? null;
            const userScopeDenial =
                CheckCrossUserScopeAuthorization(scopedUserId, 'UserID', user) ??
                CheckCrossUserScopeAuthorization(requestForUserId, 'RequestForUserID', user);
            if (userScopeDenial) {
                return { Success: false, ResultCode: 'ACCESS_DENIED', Message: userScopeDenial };
            }

            const parsedInput = this.buildRunInput(params, user, provider, scopedUserId, requestForUserId);
            if ('ErrorMessage' in parsedInput) {
                return {
                    Success: false,
                    ResultCode: 'INVALID_CONFIGURATION',
                    Message: parsedInput.ErrorMessage,
                };
            }
            const result = await this.CreateWorkflowRunner().Execute(parsedInput);
            this.writeOrchestratorOutputs(params, result);
            return this.mapWorkflowResultToActionResult(result);
        } catch (err: unknown) {
            // H1: Never forward raw exception text into ActionExecutionLogs or scheduled job notifications.
            const sanitized = LogAndSanitizeStepError(
                err,
                'RunAgentLearningCycleAction',
                'Agent Learning Cycle orchestrator encountered an unexpected error',
            );
            return {
                Success: false,
                ResultCode: sanitized.GovernanceCode
                    ? MapGovernanceErrorToWorkflowCode(sanitized.GovernanceCode)
                    : 'ERROR',
                Message: sanitized.SafeMessage,
            };
        }
    }

    /** Overrideable factory for injecting a custom {@link CanonLearningCycleWorkflowRunner}. */
    protected CreateWorkflowRunner(): CanonLearningCycleWorkflowRunner {
        return new DefaultCanonLearningCycleWorkflowRunner();
    }

    private buildRunInput(
        params: RunActionParams,
        user: UserInfo,
        provider: IMetadataProvider,
        scopedUserId: string | null,
        requestForUserId: string | null,
    ): CanonLearningCycleWorkflowRunInput | { readonly ErrorMessage: string } {
        // Astra M11: Enforce strict parameter-specific domains across all 8 numeric inputs before starting.
        const parsedMaxCost = ParseStrictOptionalNumber(params, 'MaxCostUSD', { Min: 0 });
        const parsedMinGateProb = ParseStrictOptionalNumber(params, 'MinGateProbability', { Min: 0, Max: 1 });
        const parsedMaxSamples = ParseStrictOptionalNumber(params, 'MaxSamples', { Min: 1, Integer: true });
        const parsedMaxSampleScanRows = ParseStrictOptionalNumber(params, 'MaxSampleScanRows', {
            Min: 1,
            Integer: true,
        });
        const parsedMaxProposals = ParseStrictOptionalNumber(params, 'MaxProposals', { Min: 1, Integer: true });
        const parsedReplayMaxTrials = ParseStrictOptionalNumber(params, 'ReplayMaxTrials', { Min: 1, Integer: true });
        const parsedCooldown = ParseStrictOptionalNumber(params, 'MemorySyncCooldownMinutes', { Min: 0 });
        const parsedWaitMaxMs = ParseStrictOptionalNumber(params, 'MemorySyncWaitMaxMs', { Min: 0, Integer: true });
        const numericErr =
            (!parsedMaxCost.Valid && parsedMaxCost.ErrorMessage) ||
            (!parsedMinGateProb.Valid && parsedMinGateProb.ErrorMessage) ||
            (!parsedMaxSamples.Valid && parsedMaxSamples.ErrorMessage) ||
            (!parsedMaxSampleScanRows.Valid && parsedMaxSampleScanRows.ErrorMessage) ||
            (!parsedMaxProposals.Valid && parsedMaxProposals.ErrorMessage) ||
            (!parsedReplayMaxTrials.Valid && parsedReplayMaxTrials.ErrorMessage) ||
            (!parsedCooldown.Valid && parsedCooldown.ErrorMessage) ||
            (!parsedWaitMaxMs.Valid && parsedWaitMaxMs.ErrorMessage) ||
            null;
        if (numericErr) {
            return { ErrorMessage: numericErr };
        }
        return {
            Provider: provider,
            User: user,
            ApplicationID: GetGraphActionString(params, 'ApplicationID') ?? null,
            TriggerSource: normalizeTriggerSource(GetGraphActionString(params, 'TriggerSource')),
            RequireConfiguredWorkflow: GetGraphActionBoolean(params, 'RequireConfiguredWorkflow', false),
            AbortSignal: params.AbortSignal,
            AgentID: GetGraphActionString(params, 'AgentID') ?? null,
            AgentName: GetGraphActionString(params, 'AgentName') ?? null,
            CompanyID: GetGraphActionString(params, 'CompanyID') ?? null,
            UserID: scopedUserId,
            RequestForUserID: requestForUserId,
            AIConfigurationName: GetGraphActionString(params, 'AIConfigurationName') ?? null,
            ProposerModelID: GetGraphActionString(params, 'ProposerModelID') ?? null,
            FalsifierModelID: GetGraphActionString(params, 'FalsifierModelID') ?? null,
            MaxCostUSD: parsedMaxCost.Valid ? parsedMaxCost.Value : undefined,
            MinGateProbability: parsedMinGateProb.Valid ? parsedMinGateProb.Value : undefined,
            MaxSamples: parsedMaxSamples.Valid ? parsedMaxSamples.Value : undefined,
            MaxSampleScanRows: parsedMaxSampleScanRows.Valid ? parsedMaxSampleScanRows.Value : undefined,
            GraphName: GetGraphActionString(params, 'GraphName') ?? null,
            ProposalID: GetGraphActionString(params, 'ProposalID') ?? null,
            ResetProposalID: GetGraphActionString(params, 'ResetProposalID') ?? null,
            MaxProposals: parsedMaxProposals.Valid ? parsedMaxProposals.Value : undefined,
            ReplayMaxTrials: parsedReplayMaxTrials.Valid ? parsedReplayMaxTrials.Value : undefined,
            RunMemoryConsolidation: getOptionalBoolean(params, 'RunMemoryConsolidation'),
            MemorySyncCooldownMinutes: parsedCooldown.Valid ? parsedCooldown.Value : undefined,
            MemorySyncWaitMaxMs: parsedWaitMaxMs.Valid ? parsedWaitMaxMs.Value : undefined,
            RunDreaming: getOptionalBoolean(params, 'RunDreaming'),
            RunAIReview: getOptionalBoolean(params, 'RunAIReview'),
            AutoPromote: getOptionalBoolean(params, 'AutoPromote'),
            RunCounterfactualReplay: getOptionalBoolean(params, 'RunCounterfactualReplay'),
            RunProvisionalExpiry: getOptionalBoolean(params, 'RunProvisionalExpiry'),
            DryRun: getOptionalBoolean(params, 'DryRun'),
            NotifyStewards: getOptionalBoolean(params, 'NotifyStewards'),
        };
    }

    private mapWorkflowResultToActionResult(
        result: CanonLearningCycleWorkflowRunResult,
    ): RunAgentLearningCycleActionResult {
        if (result.IsMisconfigured) {
            return {
                Success: false,
                ResultCode: 'WORKFLOW_MISCONFIGURED',
                Message: result.ErrorMessage ?? 'Configured Agent Learning Cycle workflow is invalid.',
                WorkflowResult: result,
            };
        }
        if (result.DisabledBySetting) {
            return {
                Success: true,
                ResultCode: 'DISABLED',
                Message: 'Agent Learning Cycle workflow is explicitly disabled by AgentLearning.CycleWorkflow.',
                WorkflowResult: result,
            };
        }
        if (result.SkippedForOverlap) {
            return {
                Success: true,
                ResultCode: 'SKIPPED',
                Message: 'Skipped overlapping Scheduled Agent Learning Cycle for matching scope ($0 no-op).',
                WorkflowResult: result,
            };
        }
        if (!result.Success) {
            return {
                Success: false,
                ResultCode: result.ErrorCode ?? 'WORKFLOW_EXECUTION_FAILED',
                Message: result.ErrorMessage ?? 'Agent Learning Cycle workflow failed.',
                WorkflowResult: result,
            };
        }

        const summary = result.FinalOutcome?.Summary;
        const message = summary
            ? `Agent Learning Cycle completed (${result.ExecutedViaWorkflow ? `workflow '${result.WorkflowAgentName}'` : 'registered steps fallback'}): ` +
              `${summary.ProposalsGenerated} generated, ${summary.ReviewedCount} reviewed ` +
              `(${summary.AutoPromotedCount} auto-promoted, ${summary.PendingHumanReviewCount} pending steward review), ` +
              `${summary.ExpiredProvisionalRaisedCount} expired provisional(s) raised.`
            : 'Agent Learning Cycle workflow completed.';

        return { Success: true, ResultCode: 'SUCCESS', Message: message, WorkflowResult: result };
    }

    private writeOrchestratorOutputs(
        params: RunActionParams,
        result: CanonLearningCycleWorkflowRunResult,
    ): void {
        // Opus R4-M8: On hard-stopped / cancelled cycles where Finalize never ran (`summary` is
        // undefined), fall back to authoritative stage results and CumulativeSpentUSD so callers
        // and telemetry still see actual spend, generated/reviewed counts, and steward attention flags.
        const summary = result.FinalOutcome?.Summary;
        const dreaming = result.DreamingResult;
        const review = result.ReviewBatchResult;
        const replay = result.ReplayVerificationResult;
        const expiry = result.ExpiryBatchResult;
        const fallbackReviewCostUSD =
            Math.round(((review?.TotalCostUSD ?? 0) + (replay?.TotalCostUSD ?? 0)) * 1_000_000) / 1_000_000;
        const fallbackTotalCostUSD =
            typeof result.CumulativeSpentUSD === 'number' && Number.isFinite(result.CumulativeSpentUSD)
                ? result.CumulativeSpentUSD
                : Math.round(((dreaming?.TotalCostUSD ?? 0) + fallbackReviewCostUSD) * 1_000_000) / 1_000_000;
        const fallbackStoppedAtCostCap =
            dreaming?.StoppedAtCostCap === true ||
            review?.StoppedAtCostCap === true ||
            replay?.StoppedAtCostCap === true ||
            result.StoppedForUnknownCost === true;
        const fallbackExpiredRaised =
            expiry?.ExpiredProvisionalResults.reduce((sum, r) => sum + r.RaisedProposalIDs.length, 0) ?? 0;
        const fallbackNeedsSteward =
            !result.Success &&
            !result.DisabledBySetting &&
            !result.IsMisconfigured &&
            result.ErrorCode !== 'CANCELLED';

        SetGraphActionOutput(params, 'ExecutedViaWorkflow', result.ExecutedViaWorkflow);
        SetGraphActionOutput(params, 'WorkflowAgentID', result.WorkflowAgentID ?? '');
        SetGraphActionOutput(params, 'WorkflowAgentName', result.WorkflowAgentName ?? '');
        SetGraphActionOutput(params, 'DisabledBySetting', result.DisabledBySetting === true);
        SetGraphActionOutput(params, 'PartialFailure', result.PartialFailure === true);
        SetGraphActionOutput(params, 'LearningCycleID', summary?.LearningCycleID ?? dreaming?.LearningCycleID ?? '');
        SetGraphActionOutput(params, 'MemoryExecuted', summary?.MemoryExecuted ?? false);
        SetGraphActionOutput(params, 'MemoryManagerRunID', summary?.MemoryManagerRunID ?? '');
        SetGraphActionOutput(params, 'DreamingExecuted', summary?.DreamingExecuted ?? dreaming?.Executed ?? false);
        SetGraphActionOutput(params, 'ProposalsGenerated', summary?.ProposalsGenerated ?? dreaming?.ProposalsGenerated ?? 0);
        SetGraphActionOutput(params, 'ReviewedCount', summary?.ReviewedCount ?? review?.ReviewedCount ?? 0);
        SetGraphActionOutput(params, 'ReviewCostUSD', summary?.ReviewCostUSD ?? fallbackReviewCostUSD);
        SetGraphActionOutput(params, 'TotalCostUSD', summary?.TotalCostUSD ?? fallbackTotalCostUSD);
        SetGraphActionOutput(params, 'StoppedAtCostCap', summary?.StoppedAtCostCap ?? fallbackStoppedAtCostCap);
        SetGraphActionOutput(params, 'AutoPromotedCount', summary?.AutoPromotedCount ?? review?.AutoPromotedCount ?? 0);
        SetGraphActionOutput(
            params,
            'AutoPromotionErrorCount',
            summary?.AutoPromotionErrorCount ?? (review ? computeAutoPromotionErrorCount(review) : 0),
        );
        SetGraphActionOutput(
            params,
            'PendingHumanReviewCount',
            summary?.PendingHumanReviewCount ?? (review ? computePendingHumanReviewCount(review) : 0),
        );
        SetGraphActionOutput(
            params,
            'AttemptCapBacklogCount',
            summary?.AttemptCapBacklogCount ?? review?.FailedReviewCount ?? 0,
        );
        SetGraphActionOutput(
            params,
            'ExpiredProvisionalRaisedCount',
            summary?.ExpiredProvisionalRaisedCount ?? fallbackExpiredRaised,
        );
        SetGraphActionOutput(params, 'NeedsStewardReview', summary?.NeedsStewardReview ?? fallbackNeedsSteward);
        SetGraphActionOutput(
            params,
            'StewardNotified',
            result.StewardNotificationOutcome?.Notified === true,
        );
        if (summary) {
            SetGraphActionOutput(params, 'CycleSummary', summary);
        }
    }
}
