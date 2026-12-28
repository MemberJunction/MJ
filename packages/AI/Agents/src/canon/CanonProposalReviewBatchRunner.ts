/**
 * @fileoverview Production Canon Proposal AI Review Batch Runner (Wave 5 Slice 5.2 / Findings
 * 594–596, 609, 633, 728–735, 739, 741, 747, 749, 750, 752–759, 768 & 769).
 *
 * @module @memberjunction/ai-agents
 */

import {
    CompositeKey, LogError, RunInEntityTransaction, RunView, ServerOperationScopeManager,
    type IMetadataProvider, type UserInfo,
} from '@memberjunction/core';
import {
    AggregatePerGraphDecisionClassAgreement, ApplyAutomaticProposalPromotion,
    GRAPH_PROPOSAL_AI_REVIEW_STAMP_OPERATION, GRAPH_PROPOSAL_REVIEW_RESET_OPERATION,
    GraphEngine, LoadCanonSettledAgreementHistory,
    LockAndReadProposalRowInTx, PROPOSAL_LEDGER_ENTITY,
    RunWithInMemoryProposalLock, type AutomaticProposalPromotionResult,
    type DecisionClassAutonomySuggestion, type ExpiredProvisionalProcessingResult,
    type MJAIAgentLearningCycleProposalEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    BLIND_SAMPLE_REVIEW_FAILURE_MESSAGE, BlindCalibrationReviewError,
    GetConfiguredCanonReviewerModelIDs, NoCredentialedReviewerModelError,
    ResolveIndependentReviewerModelID, ReviewCanonProposalWithAI,
    type ICanonAIReviewerModel, type ReviewCanonProposalWithAIResult,
} from './CanonProposalAIReviewer';
import {
    ExecuteCanonProvisionalExpiryStage,
    LoadProposalDependentsForReview, LoadProposalEvidenceLinksForReview,
    ReadCanonReviewBatchCaps, RecordFailedCanonReviewAttemptOnProposal,
    type CanonProposalReviewBatchCaps,
} from './CanonProposalReviewBatchHelpers';
import { LearningPromptExecutionError } from '../learning/CanonLearningPromptUtils';
import { AssertCanonOperationNotAborted, CanonGovernanceError } from './CanonGovernanceError';

const GRAPHS_ENTITY = 'MJ: Graphs';
const MAX_CREDENTIAL_SKIP_SCAN_PAGES = 3; // Bounds pagination when scanning past credential-skipped proposals (Astra M8)

type TransactableProvider = Parameters<typeof RunInEntityTransaction>[0];

function toTransactableProvider(provider: IMetadataProvider): TransactableProvider {
    return 'SupportsEntityTransactions' in provider &&
        (provider as { SupportsEntityTransactions?: boolean }).SupportsEntityTransactions === true &&
        'BeginEntityTransaction' in provider
        ? (provider as TransactableProvider)
        : undefined;
}

/** Input parameters for {@link RunCanonProposalReviewBatch}. */
export interface RunCanonProposalReviewBatchParams {
    readonly GraphIDs: readonly string[];
    readonly ProposalID?: string | null;
    readonly MaxProposals?: number;
    /** Whether to run independent AI review on pending proposals (default `true`, Finding 749). */
    readonly RunAIReview?: boolean;
    /** Whether to run D28 expired-Provisional ratification scans (default `true`, Finding 749). */
    readonly RunProvisionalExpiry?: boolean;
    readonly AutoPromote?: boolean;
    /** Explicit reviewer model ID override (must belong to `'Canon Proposal Reviewer'` config unless `ReviewerModel` is injected, Finding 734). */
    readonly ReviewerModelID?: string | null;
    readonly ReviewerModel?: ICanonAIReviewerModel;
    readonly Now?: Date;
    readonly ContextUser: UserInfo;
    readonly Provider?: IMetadataProvider;
    /** Optional cooperative cancellation signal checked before each proposal and expiry page. */
    readonly AbortSignal?: AbortSignal;
    /** Optional pre-call USD budget cap for AI review prompt executions in this batch (checked before each proposal). */
    readonly MaxCostUSD?: number;
}

/** Per-proposal outcome recorded by {@link RunCanonProposalReviewBatch}. */
export interface CanonProposalReviewBatchItemOutcome {
    readonly ProposalID: string;
    readonly GraphID: string;
    readonly Success: boolean;
    readonly Decision: MJAIAgentLearningCycleProposalEntity['AIReviewerDecision'];
    readonly AutoPromoted: boolean;
    readonly TargetStatus: 'Approved' | 'Provisional' | 'Proposed' | null;
    readonly AttemptCount?: number;
    readonly AttemptCapReached?: boolean;
    readonly ErrorMessage?: string;
    /** Populated when AI review stamp succeeded but subsequent auto-promotion threw (Finding 769). */
    readonly AutoPromotionError?: string;
    /** Recorded USD cost of this proposal review prompt run when available. */
    readonly CostUSD?: number | null;
    /** True when the review model prompt actually executed (used for A2 unknown-cost fail-closed accounting). */
    readonly PromptExecuted?: boolean;
}

/** Proposal explicitly skipped by {@link RunCanonProposalReviewBatch} with reason (Findings 730 & 731). */
export interface CanonProposalReviewBatchSkippedItem {
    readonly ProposalID: string;
    readonly GraphID: string | null;
    readonly Reason: string;
}

/** Per-graph provisional expiry failure surfaced by {@link RunCanonProposalReviewBatch} (Finding 732). */
export interface CanonProposalReviewExpiryError {
    readonly GraphID: string;
    readonly ErrorMessage: string;
}

/** Aggregate result returned by {@link RunCanonProposalReviewBatch}. */
export interface RunCanonProposalReviewBatchResult {
    readonly ReviewedCount: number;
    readonly AutoPromotedCount: number;
    readonly FailedCount: number;
    readonly SkippedCount: number;
    readonly AttemptCapReachedCount: number;
    readonly PendingRemainingCount: number;
    /** Count of open `Awaiting Approval` proposals whose scope is not `MJ: Graphs` (Finding 756). */
    readonly NonGraphScopeCount: number;
    /** Count of open `Awaiting Approval` proposals in `GraphIDs` currently in `AIReviewState = 'Failed'` or at attempt cap (Finding 756). */
    readonly FailedReviewCount: number;
    readonly CapsApplied: CanonProposalReviewBatchCaps;
    readonly AutonomyHistoryTruncated: boolean;
    readonly Items: readonly CanonProposalReviewBatchItemOutcome[];
    readonly SkippedItems: readonly CanonProposalReviewBatchSkippedItem[];
    readonly ExpiredProvisionalResults: readonly ExpiredProvisionalProcessingResult[];
    readonly ExpiryErrors: readonly CanonProposalReviewExpiryError[];
    readonly AutonomySuggestions: readonly DecisionClassAutonomySuggestion[];
    /** Accumulated USD cost recorded across AI review calls in this batch. */
    readonly TotalCostUSD?: number;
    /** True when batch review stopped early because `MaxCostUSD` was reached (checked pre-call). */
    readonly StoppedAtCostCap?: boolean;
    /** True when batch review stopped fail-closed because a capped review call reported unknown cost (A2). */
    readonly StoppedForUnknownCost?: boolean;
    /** Count of still-pending proposals skipped at `$0` due to unavailable independent reviewer credentials. */
    readonly CredentialSkippedCount?: number;
}

function resolveBatchProvider(params: { readonly Provider?: IMetadataProvider; readonly ContextUser: UserInfo }): IMetadataProvider {
    // Finding 768: never silently fall back to global Metadata.Provider; require explicit Provider or ContextUser.OwningProvider.
    const provider = params.Provider ?? params.ContextUser?.OwningProvider;
    if (!provider) {
        throw new Error('RunCanonProposalReviewBatch: no metadata provider available (pass params.Provider, Finding 768).');
    }
    return provider;
}

function extractAuthoritativeProposalGraphId(
    proposal: Pick<MJAIAgentLearningCycleProposalEntity, 'PrimaryScopeEntityID' | 'PrimaryScopeRecordID'>,
    graphsEntityId: string | null,
): string | null {
    const recId = proposal.PrimaryScopeRecordID?.trim() ?? '';
    if (!recId) return null;
    if (graphsEntityId && (!proposal.PrimaryScopeEntityID || !UUIDsEqual(proposal.PrimaryScopeEntityID, graphsEntityId))) {
        return null;
    }
    return recId;
}

/**
 * Resets a `'Failed'` (or attempt-capped) AI review state on an open `'Awaiting Approval'` proposal
 * back to `'Pending'` with `AIReviewAttemptCount = 0` so it can be retried (Finding 756).
 * Requires `Owner` OR per-graph `Approve` permission on the proposal's authoritative graph.
 */
export async function ResetFailedCanonProposalReview(
    proposalId: string,
    contextUser: UserInfo,
    provider?: IMetadataProvider,
    abortSignal?: AbortSignal,
    validateBeforeResetInTx?: () => Promise<void>,
    additionalLockProposalId?: string | null,
): Promise<{ readonly ProposalID: string; readonly Reset: boolean }> {
    AssertCanonOperationNotAborted(abortSignal, 'ResetFailedCanonProposalReview');
    const trimmedId = (proposalId ?? '').trim();
    if (!trimmedId) {
        throw new Error('ResetFailedCanonProposalReview: proposalId is required.');
    }
    const resolvedProvider = resolveBatchProvider({ Provider: provider, ContextUser: contextUser });
    const graphsEntityId = resolvedProvider.EntityByName?.(GRAPHS_ENTITY)?.ID ?? null;

    const entity = await resolvedProvider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, contextUser);
    if (!(await entity.InnerLoad(CompositeKey.FromID(trimmedId)))) { // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
        throw new CanonGovernanceError(
            'NOT_FOUND',
            `ResetFailedCanonProposalReview: proposal '${trimmedId}' not found or unreadable.`,
        );
    }
    const graphId = extractAuthoritativeProposalGraphId(entity, graphsEntityId);
    const isOwner = contextUser.Type?.trim().toLowerCase() === 'owner';
    if (!isOwner) {
        if (!graphId) {
            throw new CanonGovernanceError(
                'OUT_OF_SCOPE',
                `ResetFailedCanonProposalReview: proposal '${trimmedId}' has no authoritative graph scope; Owner permission required (Finding 756).`,
            );
        }
        const canApprove = await GraphEngine.Instance.CanUserApproveGraph(contextUser, graphId, resolvedProvider);
        if (!canApprove) {
            throw new CanonGovernanceError(
                'ACCESS_DENIED',
                `ResetFailedCanonProposalReview: user '${contextUser.Name || contextUser.ID}' lacks Owner or Approve permission on graph '${graphId}' (Finding 756).`,
            );
        }
    }

    const doReset = async (): Promise<void> => {
        AssertCanonOperationNotAborted(abortSignal, 'ResetFailedCanonProposalReview');
        if (typeof (resolvedProvider as { ExecuteSQL?: unknown }).ExecuteSQL === 'function') {
            // Astra R3-M6: Lock both ResetProposalID and any distinct ReplayProposalID in deterministic
            // UUID order inside the same transaction to eliminate cross-record races and deadlocks.
            const extraLockId = additionalLockProposalId?.trim() || null;
            const lockIds =
                extraLockId && !UUIDsEqual(extraLockId, trimmedId)
                    ? [trimmedId, extraLockId].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()))
                    : [trimmedId];
            let locked: Awaited<ReturnType<typeof LockAndReadProposalRowInTx>> | null = null;
            for (const lid of lockIds) {
                const row = await LockAndReadProposalRowInTx(lid, contextUser, resolvedProvider, 'AI review reset');
                if (UUIDsEqual(lid, trimmedId)) {
                    locked = row;
                }
            }
            if (!locked || locked.Status !== 'Awaiting Approval' || locked.AIReviewedAt != null) {
                throw new CanonGovernanceError(
                    'INVALID_PROPOSAL_STATE',
                    `ResetFailedCanonProposalReview: proposal '${trimmedId}' is already reviewed or not 'Awaiting Approval' (Status='${locked?.Status ?? 'unknown'}').`,
                );
            }
            if (locked.AIReviewState !== 'Failed' && Math.max(0, Number(locked.AIReviewAttemptCount ?? 0)) === 0) {
                throw new CanonGovernanceError(
                    'INVALID_PROPOSAL_STATE',
                    `ResetFailedCanonProposalReview: proposal '${trimmedId}' is not in Failed/retrying state (AIReviewState='${String(locked.AIReviewState ?? 'Pending')}', AIReviewAttemptCount=${String(locked.AIReviewAttemptCount ?? 0)}).`,
                );
            }
        } else {
            if (entity.Status !== 'Awaiting Approval' || entity.AIReviewedAt != null) {
                throw new CanonGovernanceError(
                    'INVALID_PROPOSAL_STATE',
                    `ResetFailedCanonProposalReview: proposal '${trimmedId}' is already reviewed or not 'Awaiting Approval' (Status='${entity.Status}').`,
                );
            }
            if (entity.AIReviewState !== 'Failed' && Math.max(0, Number(entity.AIReviewAttemptCount ?? 0)) === 0) {
                throw new CanonGovernanceError(
                    'INVALID_PROPOSAL_STATE',
                    `ResetFailedCanonProposalReview: proposal '${trimmedId}' is not in Failed/retrying state (AIReviewState='${String(entity.AIReviewState ?? 'Pending')}', AIReviewAttemptCount=${String(entity.AIReviewAttemptCount ?? 0)}).`,
                );
            }
        }
        AssertCanonOperationNotAborted(abortSignal, 'ResetFailedCanonProposalReview');
        if (validateBeforeResetInTx) {
            await validateBeforeResetInTx();
            AssertCanonOperationNotAborted(abortSignal, 'ResetFailedCanonProposalReview');
        }
        entity.AIReviewAttemptCount = 0;
        entity.AIReviewState = 'Pending';
        entity.AIReviewLastError = null;
        const saved = await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_REVIEW_RESET_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [PROPOSAL_LEDGER_ENTITY],
                userId: contextUser.ID,
                targetRecordId: entity.ID,
            },
            () => entity.Save(),
        );
        if (!saved) {
            throw new Error(
                `ResetFailedCanonProposalReview: failed saving reset on proposal '${trimmedId}': ${entity.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
        }
    };

    const txProvider = toTransactableProvider(resolvedProvider);
    if (txProvider) {
        await RunWithInMemoryProposalLock(
            trimmedId,
            resolvedProvider,
            `Proposal '${trimmedId}' is locked concurrently.`,
            () => RunInEntityTransaction(txProvider, doReset),
        );
    } else {
        await RunWithInMemoryProposalLock(
            trimmedId,
            resolvedProvider,
            `Proposal '${trimmedId}' is locked concurrently.`,
            doReset,
        );
    }
    return { ProposalID: entity.ID, Reset: true };
}

/**
 * Production orchestrator for Canon Wave 5 Slices 5.2 & 5.3 (Findings 594–596, 609, 633,
 * 728–735, 739, 747, 749, 750, 752–759, 768 & 769).
 */
export async function RunCanonProposalReviewBatch(
    params: RunCanonProposalReviewBatchParams,
): Promise<RunCanonProposalReviewBatchResult> {
    AssertCanonOperationNotAborted(params.AbortSignal, 'RunCanonProposalReviewBatch');
    const provider = resolveBatchProvider(params);
    const contextUser = params.ContextUser;
    const uniqueGraphIds = Array.from(new UUIDSet(params.GraphIDs.filter((id) => id.trim().length > 0)));
    const caps = await ReadCanonReviewBatchCaps(params.MaxProposals, contextUser, provider);

    if (uniqueGraphIds.length === 0) {
        return buildEmptyBatchResult(caps);
    }

    await verifyBatchCallerAuthorizationAndModel(uniqueGraphIds, params, contextUser, provider);

    const runAIReview = params.RunAIReview !== false;
    const runProvisionalExpiry = params.RunProvisionalExpiry !== false;
    const autoPromote = params.AutoPromote !== false;
    const now = params.Now ?? new Date();
    const graphsEntityId = provider.EntityByName?.(GRAPHS_ENTITY)?.ID ?? null;
    const explicitReviewerModelId = params.ReviewerModelID?.trim() || null;

    const reviewOutcome = runAIReview
        ? await executeAIReviewStage({
              GraphIDs: uniqueGraphIds, GraphsEntityID: graphsEntityId, SingleProposalID: params.ProposalID ?? null,
              ExplicitReviewerModelID: explicitReviewerModelId, ReviewerModel: params.ReviewerModel,
              AutoPromote: autoPromote, Now: now, Caps: caps, ContextUser: contextUser, Provider: provider,
              AbortSignal: params.AbortSignal, MaxCostUSD: params.MaxCostUSD,
          })
        : {
              ReviewedCount: 0, AutoPromotedCount: 0, FailedCount: 0, AttemptCapReachedCount: 0,
              PendingRemainingCount: 0, NonGraphScopeCount: 0, FailedReviewCount: 0,
              TotalCostUSD: 0, StoppedAtCostCap: false, StoppedForUnknownCost: false, CredentialSkippedCount: 0,
              Items: [] as CanonProposalReviewBatchItemOutcome[], SkippedItems: [] as CanonProposalReviewBatchSkippedItem[],
          };

    const expiryOutcome = runProvisionalExpiry
        ? await ExecuteCanonProvisionalExpiryStage(
              uniqueGraphIds,
              now,
              caps.MaxExpiryPagesPerGraph,
              contextUser,
              provider,
              params.AbortSignal,
          )
        : { Results: [] as ExpiredProvisionalProcessingResult[], Errors: [] as CanonProposalReviewExpiryError[] };

    const autonomy = await computeReadOnlyAutonomySuggestions(uniqueGraphIds, caps.MaxAutonomyHistoryRows, contextUser, provider);

    return {
        ReviewedCount: reviewOutcome.ReviewedCount, AutoPromotedCount: reviewOutcome.AutoPromotedCount,
        FailedCount: reviewOutcome.FailedCount, SkippedCount: reviewOutcome.SkippedItems.length,
        AttemptCapReachedCount: reviewOutcome.AttemptCapReachedCount, PendingRemainingCount: reviewOutcome.PendingRemainingCount,
        NonGraphScopeCount: reviewOutcome.NonGraphScopeCount, FailedReviewCount: reviewOutcome.FailedReviewCount,
        CapsApplied: caps, AutonomyHistoryTruncated: autonomy.Truncated,
        Items: reviewOutcome.Items, SkippedItems: reviewOutcome.SkippedItems,
        ExpiredProvisionalResults: expiryOutcome.Results, ExpiryErrors: expiryOutcome.Errors, AutonomySuggestions: autonomy.Suggestions,
        TotalCostUSD: reviewOutcome.TotalCostUSD, StoppedAtCostCap: reviewOutcome.StoppedAtCostCap,
        StoppedForUnknownCost: reviewOutcome.StoppedForUnknownCost,
        CredentialSkippedCount: reviewOutcome.CredentialSkippedCount,
    };
}

function buildEmptyBatchResult(caps: CanonProposalReviewBatchCaps): RunCanonProposalReviewBatchResult {
    return {
        ReviewedCount: 0, AutoPromotedCount: 0, FailedCount: 0, SkippedCount: 0,
        AttemptCapReachedCount: 0, PendingRemainingCount: 0, NonGraphScopeCount: 0, FailedReviewCount: 0,
        CapsApplied: caps, AutonomyHistoryTruncated: false,
        Items: [], SkippedItems: [], ExpiredProvisionalResults: [], ExpiryErrors: [], AutonomySuggestions: [],
        TotalCostUSD: 0, StoppedAtCostCap: false, StoppedForUnknownCost: false, CredentialSkippedCount: 0,
    };
}

async function verifyBatchCallerAuthorizationAndModel(
    uniqueGraphIds: readonly string[],
    params: RunCanonProposalReviewBatchParams,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<void> {
    for (const gid of uniqueGraphIds) {
        const canUse = await GraphEngine.Instance.CanUserUseGraph(contextUser, gid, provider);
        if (!canUse) {
            throw new CanonGovernanceError(
                'ACCESS_DENIED',
                `RunCanonProposalReviewBatch: user '${contextUser.Name || contextUser.ID}' lacks Use permission on graph '${gid}' (A36).`,
            );
        }
    }
    const explicitReviewerModelId = params.ReviewerModelID?.trim() || null;
    if (explicitReviewerModelId && !params.ReviewerModel) {
        const configuredIds = await GetConfiguredCanonReviewerModelIDs(contextUser);
        if (!configuredIds.some((id) => UUIDsEqual(id, explicitReviewerModelId))) {
            throw new Error(
                `RunCanonProposalReviewBatch: ReviewerModelID '${explicitReviewerModelId}' is not an active model in the 'Canon Proposal Reviewer' configuration (Finding 734).`,
            );
        }
    }
}

async function executeAIReviewStage(input: {
    readonly GraphIDs: readonly string[];
    readonly GraphsEntityID: string | null;
    readonly SingleProposalID: string | null;
    readonly ExplicitReviewerModelID: string | null;
    readonly ReviewerModel?: ICanonAIReviewerModel;
    readonly AutoPromote: boolean;
    readonly Now: Date;
    readonly Caps: CanonProposalReviewBatchCaps;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
    readonly AbortSignal?: AbortSignal;
    readonly MaxCostUSD?: number;
}): Promise<{
    readonly ReviewedCount: number;
    readonly AutoPromotedCount: number;
    readonly FailedCount: number;
    readonly AttemptCapReachedCount: number;
    readonly PendingRemainingCount: number;
    readonly NonGraphScopeCount: number;
    readonly FailedReviewCount: number;
    readonly TotalCostUSD: number;
    readonly StoppedAtCostCap: boolean;
    readonly StoppedForUnknownCost: boolean;
    readonly CredentialSkippedCount: number;
    readonly Items: CanonProposalReviewBatchItemOutcome[];
    readonly SkippedItems: CanonProposalReviewBatchSkippedItem[];
}> {
    const allowedGraphSet = new UUIDSet(input.GraphIDs);
    const diagnosticCounts = input.SingleProposalID
        ? { NonGraphScopeCount: 0, FailedReviewCount: 0 }
        : await countExcludedUnreviewedProposals(
              input.GraphIDs,
              input.GraphsEntityID,
              input.Caps.MaxReviewAttempts,
              input.ContextUser,
              input.Provider,
          );

    const items: CanonProposalReviewBatchItemOutcome[] = [];
    const skippedItems: CanonProposalReviewBatchSkippedItem[] = [];
    const seenProposalIds = new UUIDSet();
    let reviewedCount = 0;
    let autoPromotedCount = 0;
    let failedCount = 0;
    let attemptCapReachedCount = 0;
    let credentialSkippedCount = 0;
    let totalCostUSD = 0;
    let stoppedAtCostCap = false;
    let stoppedForUnknownCost = false;
    let deferredForBudgetCount = 0;
    let remainingBeyondLoaded = 0;
    let keysetCursor: { readonly CreatedAtIso: string; readonly ID: string } | null = null;
    const hasBudgetCap = typeof input.MaxCostUSD === 'number' && Number.isFinite(input.MaxCostUSD);
    const maxPages = input.SingleProposalID ? 1 : MAX_CREDENTIAL_SKIP_SCAN_PAGES;

    for (let page = 0; page < maxPages; page++) {
        const loaded = await loadPendingProposalsForReview(
            input.GraphIDs,
            allowedGraphSet,
            input.GraphsEntityID,
            input.SingleProposalID,
            input.Caps,
            input.ContextUser,
            input.Provider,
            keysetCursor,
        );
        skippedItems.push(...loaded.SkippedItems);
        remainingBeyondLoaded = loaded.PendingRemainingCount;
        const pageProposals = loaded.Proposals.filter((p) => !seenProposalIds.Has(p.ID));
        if (pageProposals.length === 0) {
            break;
        }
        keysetCursor = loaded.NextKeysetCursor;
        let pageCredentialSkips = 0;

        for (let idx = 0; idx < pageProposals.length; idx++) {
            const proposal = pageProposals[idx];
            seenProposalIds.Add(proposal.ID);
            AssertCanonOperationNotAborted(input.AbortSignal, 'RunCanonProposalReviewBatch');
            if (reviewedCount + failedCount >= input.Caps.EffectiveBatchSize) {
                remainingBeyondLoaded += pageProposals.length - idx;
                break;
            }
            if (hasBudgetCap && (input.MaxCostUSD! <= 0 || totalCostUSD >= input.MaxCostUSD!)) {
                stoppedAtCostCap = true;
                deferredForBudgetCount += pageProposals.length - idx;
                break;
            }
            const graphId = extractAuthoritativeProposalGraphId(proposal, input.GraphsEntityID);
            if (!graphId || !allowedGraphSet.Has(graphId)) {
                skippedItems.push({
                    ProposalID: proposal.ID,
                    GraphID: graphId,
                    Reason: 'Proposal has no valid target graph within the authorized GraphIDs scope (Finding 729).',
                });
                continue;
            }
            const priorAttempts = Math.max(0, Math.floor(Number(proposal.AIReviewAttemptCount ?? 0)));
            if (proposal.AIReviewState === 'Failed' || priorAttempts >= input.Caps.MaxReviewAttempts) {
                skippedItems.push({
                    ProposalID: proposal.ID,
                    GraphID: graphId,
                    Reason: `Review attempt cap reached (${priorAttempts}/${input.Caps.MaxReviewAttempts}); marked Failed (Finding 755).`,
                });
                continue;
            }

            const outcome = await processSingleProposalInBatch({
                Proposal: proposal,
                GraphID: graphId,
                PriorAttempts: priorAttempts,
                ExplicitReviewerModelID: input.ExplicitReviewerModelID,
                ReviewerModel: input.ReviewerModel,
                AutoPromote: input.AutoPromote,
                Now: input.Now,
                Caps: input.Caps,
                ContextUser: input.ContextUser,
                Provider: input.Provider,
                AbortSignal: input.AbortSignal,
            });
            if ('Skipped' in outcome) {
                skippedItems.push({
                    ProposalID: proposal.ID,
                    GraphID: graphId,
                    Reason: outcome.Reason,
                });
                if (outcome.CredentialUnavailable) {
                    credentialSkippedCount++;
                    pageCredentialSkips++;
                }
                continue;
            }
            items.push(outcome);
            // Astra H4 / Opus HIGH-1: Charge BOTH succeeded and failed prompt executions, and
            // fail closed (A2) on unknown cost whenever a USD budget cap is active.
            if (typeof outcome.CostUSD === 'number' && Number.isFinite(outcome.CostUSD) && outcome.CostUSD >= 0) {
                totalCostUSD += outcome.CostUSD;
            } else if (hasBudgetCap && outcome.PromptExecuted !== false) {
                stoppedForUnknownCost = true;
                stoppedAtCostCap = true;
                if (outcome.Success) {
                    reviewedCount++;
                    if (outcome.AutoPromoted) autoPromotedCount++;
                } else {
                    failedCount++;
                    if (outcome.AttemptCapReached) attemptCapReachedCount++;
                }
                deferredForBudgetCount += pageProposals.length - (idx + 1);
                break;
            }
            if (outcome.Success) {
                reviewedCount++;
                if (outcome.AutoPromoted) autoPromotedCount++;
            } else {
                failedCount++;
                if (outcome.AttemptCapReached) attemptCapReachedCount++;
            }
        }

        if (
            stoppedAtCostCap ||
            stoppedForUnknownCost ||
            remainingBeyondLoaded === 0 ||
            pageCredentialSkips === 0 ||
            reviewedCount + failedCount >= input.Caps.EffectiveBatchSize
        ) {
            break;
        }
    }

    return {
        ReviewedCount: reviewedCount,
        AutoPromotedCount: autoPromotedCount,
        FailedCount: failedCount,
        AttemptCapReachedCount: attemptCapReachedCount,
        PendingRemainingCount: remainingBeyondLoaded + deferredForBudgetCount + credentialSkippedCount,
        NonGraphScopeCount: diagnosticCounts.NonGraphScopeCount,
        FailedReviewCount: diagnosticCounts.FailedReviewCount + attemptCapReachedCount,
        TotalCostUSD: Math.round(totalCostUSD * 1_000_000) / 1_000_000,
        StoppedAtCostCap: stoppedAtCostCap,
        StoppedForUnknownCost: stoppedForUnknownCost,
        CredentialSkippedCount: credentialSkippedCount,
        Items: items,
        SkippedItems: skippedItems,
    };
}

async function processSingleProposalInBatch(input: {
    readonly Proposal: MJAIAgentLearningCycleProposalEntity;
    readonly GraphID: string;
    readonly PriorAttempts: number;
    readonly ExplicitReviewerModelID: string | null;
    readonly ReviewerModel?: ICanonAIReviewerModel;
    readonly AutoPromote: boolean;
    readonly Now: Date;
    readonly Caps: CanonProposalReviewBatchCaps;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
    readonly AbortSignal?: AbortSignal;
}): Promise<
    | CanonProposalReviewBatchItemOutcome
    | { readonly Skipped: true; readonly Reason: string; readonly CredentialUnavailable?: boolean }
> {
    const { Proposal: proposal, GraphID: graphId, Caps: caps, ContextUser: contextUser, Provider: provider } = input;
    AssertCanonOperationNotAborted(input.AbortSignal, 'RunCanonProposalReviewBatch');
    let reviewResult: ReviewCanonProposalWithAIResult;
    try {
        const reviewerModelId =
            input.ExplicitReviewerModelID ||
            (await ResolveIndependentReviewerModelID(proposal.ProposingModelID, contextUser));
        AssertCanonOperationNotAborted(input.AbortSignal, 'RunCanonProposalReviewBatch');
        const [evidenceResult, dependentsResult] = await Promise.all([
            LoadProposalEvidenceLinksForReview(proposal.ID, caps.MaxEvidenceLinks, contextUser, provider, {
                TargetGraphID: graphId,
                ProposerUserID: proposal.UserID,
                Focus: { GraphEdgeID: proposal.AppliedGraphEdgeID, GraphConceptID: proposal.AppliedGraphConceptID },
            }),
            LoadProposalDependentsForReview(proposal, caps.MaxDependents, contextUser, provider, graphId),
        ]);
        AssertCanonOperationNotAborted(input.AbortSignal, 'RunCanonProposalReviewBatch');
        // Finding 769: run AI review stamp first with AutoPromoteAfterReview = false so an auto-promotion
        // error after the stamp is already saved NEVER marks the review itself failed or increments retry state.
        reviewResult = await ReviewCanonProposalWithAI({
            Proposal: proposal,
            GraphID: graphId,
            ReviewerModelID: reviewerModelId,
            TargetSummary: `${proposal.ProposalType}: ${proposal.Title}`,
            EvidenceLinks: evidenceResult.Links,
            EvidenceLinksTruncated: evidenceResult.Truncated,
            TotalEvidenceLinksCount: evidenceResult.TotalCount,
            ExcerptsWithheld: evidenceResult.ExcerptsWithheld,
            ExcerptsWithheldReason: evidenceResult.ExcerptsWithheldReason,
            Dependents: dependentsResult.Dependents,
            DependentsTruncated: dependentsResult.Truncated,
            TotalDependentsCount: dependentsResult.TotalCount,
            ReviewerModel: input.ReviewerModel,
            ReviewedAt: input.Now,
            AutoPromoteAfterReview: false,
            AbortSignal: input.AbortSignal,
            ContextUser: contextUser,
            Provider: provider,
        });
    } catch (err: unknown) {
        // R2-M5 / Astra H7: Cooperative cancellation MUST NOT consume retry attempts or mark proposal Failed.
        if (err instanceof CanonGovernanceError && err.Code === 'CANCELLED') {
            throw err;
        }
        if (input.AbortSignal?.aborted) {
            AssertCanonOperationNotAborted(input.AbortSignal, 'RunCanonProposalReviewBatch');
        }
        // R2-H5: Missing reviewer vendor credentials is an environment skip ($0 no-op), NOT a proposal failure.
        if (err instanceof NoCredentialedReviewerModelError) {
            return { Skipped: true, CredentialUnavailable: true, Reason: err.message };
        }
        const isBlindFailure = err instanceof BlindCalibrationReviewError;
        const promptExecuted =
            err instanceof LearningPromptExecutionError ||
            (err instanceof BlindCalibrationReviewError && err.PromptExecuted);
        const failureCostUSD =
            err instanceof LearningPromptExecutionError
                ? err.CostUSD
                : err instanceof BlindCalibrationReviewError
                  ? err.CostUSD ?? null
                  : null;
        const rawMsg = err instanceof Error ? err.message : String(err);
        // Findings 836, 879, 907: never persist raw prompt-runner error text or confidence values on blind items,
        // while still logging CauseDetail on the server for operator diagnostics.
        const clientSafeMsg = isBlindFailure ? BLIND_SAMPLE_REVIEW_FAILURE_MESSAGE : rawMsg;
        const serverDiagnostic = isBlindFailure
            ? `${BLIND_SAMPLE_REVIEW_FAILURE_MESSAGE} [server diagnostic: ${err.CauseDetail}]`
            : rawMsg;
        LogError(`RunCanonProposalReviewBatch: failed reviewing proposal '${proposal.ID}': ${serverDiagnostic}`);
        const recorded = await RecordFailedCanonReviewAttemptOnProposal({
            ProposalID: proposal.ID,
            FallbackPriorAttempts: input.PriorAttempts,
            MaxAttempts: caps.MaxReviewAttempts,
            ErrorMessage: clientSafeMsg,
            BlindFailureMessage: BLIND_SAMPLE_REVIEW_FAILURE_MESSAGE,
            IsBlindFailure: isBlindFailure,
            ContextUser: contextUser,
            Provider: provider,
            AbortSignal: input.AbortSignal,
        });
        return {
            ProposalID: proposal.ID,
            GraphID: graphId,
            Success: false,
            Decision: null,
            AutoPromoted: false,
            TargetStatus: null,
            AttemptCount: recorded.AttemptCount,
            AttemptCapReached: recorded.CapReached,
            CostUSD: failureCostUSD,
            PromptExecuted: promptExecuted,
            ErrorMessage: recorded.SaveError
                ? `${clientSafeMsg} (attempt state save failed: ${recorded.SaveError})`
                : clientSafeMsg,
        };
    }

    // Finding 753 & 769: only attempt auto-promotion for non-blind Approve verdicts; isolate errors after stamp save.
    let autoPromotionResult: AutomaticProposalPromotionResult | null = null;
    let autoPromotionError: string | undefined;
    if (
        input.AutoPromote &&
        !reviewResult.Brief.IsRecommendationHidden &&
        reviewResult.Brief.Recommendation?.Decision === 'Approve' &&
        proposal.Status === 'Awaiting Approval' &&
        (proposal.AppliedGraphConceptID || proposal.AppliedGraphEdgeID) &&
        toTransactableProvider(provider)
    ) {
        AssertCanonOperationNotAborted(input.AbortSignal, 'RunCanonProposalReviewBatch');
        try {
            autoPromotionResult = await ApplyAutomaticProposalPromotion(
                { Proposal: proposal, Now: input.Now },
                contextUser,
                provider,
            );
        } catch (promoErr: unknown) {
            autoPromotionError = promoErr instanceof Error ? promoErr.message : String(promoErr);
            LogError(`RunCanonProposalReviewBatch: post-review auto-promotion failed on proposal '${proposal.ID}': ${autoPromotionError}`);
        }
    }

    return {
        ProposalID: proposal.ID,
        GraphID: graphId,
        Success: true,
        Decision: reviewResult.Brief.IsRecommendationHidden ? null : reviewResult.Proposal.AIReviewerDecision,
        AutoPromoted: autoPromotionResult?.Promoted === true,
        TargetStatus: autoPromotionResult?.TargetStatus ?? null,
        AttemptCount: input.PriorAttempts + 1,
        AttemptCapReached: false,
        CostUSD: reviewResult.CostUSD ?? null,
        PromptExecuted: true,
        ...(autoPromotionError ? { AutoPromotionError: autoPromotionError } : {}),
    };
}

/**
 * Finding 755 & 836: reloads stored proposal state under lock/transaction, increments `AIReviewAttemptCount`,
 * sets `AIReviewState` (`'Retrying'` or `'Failed'`) and `AIReviewLastError` (redacted for blind samples),
 * and verifies `Save()`.
 */
// Attempt-failure recording delegated to RecordFailedCanonReviewAttemptOnProposal in CanonProposalReviewBatchHelpers.ts.

async function countExcludedUnreviewedProposals(
    graphIds: readonly string[],
    graphsEntityId: string | null,
    maxReviewAttempts: number,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{ readonly NonGraphScopeCount: number; readonly FailedReviewCount: number }> {
    const rv = RunView.FromMetadataProvider(provider);
    const scopeClause = graphsEntityId ? `[PrimaryScopeEntityID] = '${EscapeSQLString(graphsEntityId)}' AND ` : '';
    const graphList = graphIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
    const nonGraphFilter = graphsEntityId
        ? `[Status] = 'Awaiting Approval' AND [AIReviewedAt] IS NULL AND ([PrimaryScopeEntityID] IS NULL OR [PrimaryScopeEntityID] <> '${EscapeSQLString(graphsEntityId)}')`
        : `[Status] = 'Awaiting Approval' AND [AIReviewedAt] IS NULL AND [PrimaryScopeRecordID] IS NULL`;
    const failedFilter =
        `${scopeClause}[PrimaryScopeRecordID] IN (${graphList}) ` +
        `AND [Status] = 'Awaiting Approval' AND [AIReviewedAt] IS NULL ` +
        `AND ([AIReviewState] = 'Failed' OR [AIReviewAttemptCount] >= ${maxReviewAttempts})`;

    const [nonGraphRes, failedRes] = await ServerOperationScopeManager.Instance.RunWithAuthority(
        {
            operationKey: GRAPH_PROPOSAL_AI_REVIEW_STAMP_OPERATION,
            source: 'ServerEngine',
            allowedEntities: [PROPOSAL_LEDGER_ENTITY],
            userId: contextUser.ID,
        },
        () =>
            rv.RunViews(
                [
                    {
                        EntityName: PROPOSAL_LEDGER_ENTITY,
                        ExtraFilter: nonGraphFilter,
                        ResultType: 'count_only',
                        BypassCache: true,
                    },
                    {
                        EntityName: PROPOSAL_LEDGER_ENTITY,
                        ExtraFilter: failedFilter,
                        ResultType: 'count_only',
                        BypassCache: true,
                    },
                ],
                contextUser,
            ),
    );
    // Finding 789: fail closed on diagnostic count query errors instead of silently reporting 0.
    if (!nonGraphRes?.Success) {
        throw new Error(
            `RunCanonProposalReviewBatch failed counting non-graph unreviewed proposals: ${nonGraphRes?.ErrorMessage ?? 'unknown error'}`,
        );
    }
    if (!failedRes?.Success) {
        throw new Error(
            `RunCanonProposalReviewBatch failed counting failed-review proposals: ${failedRes?.ErrorMessage ?? 'unknown error'}`,
        );
    }
    return {
        NonGraphScopeCount: nonGraphRes.TotalRowCount ?? 0,
        FailedReviewCount: failedRes.TotalRowCount ?? 0,
    };
}

async function loadPendingProposalsForReview(
    graphIds: readonly string[],
    allowedGraphSet: UUIDSet,
    graphsEntityId: string | null,
    singleProposalId: string | null,
    caps: CanonProposalReviewBatchCaps,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    keysetCursor: { readonly CreatedAtIso: string; readonly ID: string } | null = null,
): Promise<{
    readonly Proposals: MJAIAgentLearningCycleProposalEntity[];
    readonly SkippedItems: CanonProposalReviewBatchSkippedItem[];
    readonly PendingRemainingCount: number;
    readonly NextKeysetCursor: { readonly CreatedAtIso: string; readonly ID: string } | null;
}> {
    if (singleProposalId?.trim()) {
        const trimmedId = singleProposalId.trim();
        const entity = await provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, contextUser);
        if (!(await entity.InnerLoad(CompositeKey.FromID(trimmedId)))) { // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
            throw new CanonGovernanceError(
                'NOT_FOUND',
                `RunCanonProposalReviewBatch: proposal '${trimmedId}' not found or unreadable.`,
            );
        }
        const ownGraphId = extractAuthoritativeProposalGraphId(entity, graphsEntityId);
        if (!ownGraphId) {
            throw new CanonGovernanceError(
                'OUT_OF_SCOPE',
                `RunCanonProposalReviewBatch: proposal '${entity.ID}' has no authoritative MJ: Graphs scope (PrimaryScopeEntityID/PrimaryScopeRecordID); refusing review (Finding 729).`,
            );
        }
        if (!allowedGraphSet.Has(ownGraphId)) {
            throw new CanonGovernanceError(
                'OUT_OF_SCOPE',
                `RunCanonProposalReviewBatch: proposal '${entity.ID}' belongs to graph '${ownGraphId}', which is outside the caller's authorized GraphIDs scope (Finding 729).`,
            );
        }
        const canUseOwn = await GraphEngine.Instance.CanUserUseGraph(contextUser, ownGraphId, provider);
        if (!canUseOwn) {
            throw new CanonGovernanceError(
                'ACCESS_DENIED',
                `RunCanonProposalReviewBatch: user '${contextUser.Name || contextUser.ID}' lacks Use permission on proposal graph '${ownGraphId}' (Finding 729).`,
            );
        }
        if (entity.AIReviewedAt != null) {
            throw new CanonGovernanceError(
                'INVALID_PROPOSAL_STATE',
                `RunCanonProposalReviewBatch: proposal '${entity.ID}' was already AI-reviewed at ${String(entity.AIReviewedAt)}; re-reviewing is refused (Finding 728).`,
            );
        }
        if (entity.Status !== 'Awaiting Approval') {
            throw new CanonGovernanceError(
                'INVALID_PROPOSAL_STATE',
                `RunCanonProposalReviewBatch: proposal '${entity.ID}' has status '${entity.Status}' (only 'Awaiting Approval' proposals may be reviewed).`,
            );
        }
        const priorAttempts = Math.max(0, Math.floor(Number(entity.AIReviewAttemptCount ?? 0)));
        if (entity.AIReviewState === 'Failed' || priorAttempts >= caps.MaxReviewAttempts) {
            throw new CanonGovernanceError(
                'INVALID_PROPOSAL_STATE',
                `RunCanonProposalReviewBatch: proposal '${entity.ID}' has reached the maximum review attempt cap (${priorAttempts}/${caps.MaxReviewAttempts}) and is marked Failed (Finding 755).`,
            );
        }
        return { Proposals: [entity], SkippedItems: [], PendingRemainingCount: 0, NextKeysetCursor: null };
    }

    const rv = RunView.FromMetadataProvider(provider);
    const scopeClause = graphsEntityId ? `[PrimaryScopeEntityID] = '${EscapeSQLString(graphsEntityId)}' AND ` : '';
    const graphList = graphIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
    const cursorClause = keysetCursor
        ? ` AND ([__mj_CreatedAt] > '${EscapeSQLString(keysetCursor.CreatedAtIso)}' OR ([__mj_CreatedAt] = '${EscapeSQLString(keysetCursor.CreatedAtIso)}' AND [ID] > '${EscapeSQLString(keysetCursor.ID)}'))`
        : '';
    // Astra R3-M8 / Opus R3-L3: Keyset cursor on (__mj_CreatedAt, ID) avoids offset-skip over shrinking pending sets.
    const filter =
        `${scopeClause}[PrimaryScopeRecordID] IN (${graphList}) ` +
        `AND [Status] = 'Awaiting Approval' AND [AIReviewedAt] IS NULL ` +
        `AND ([AIReviewState] IS NULL OR [AIReviewState] IN ('Pending', 'Retrying')) ` +
        `AND [AIReviewAttemptCount] < ${caps.MaxReviewAttempts}${cursorClause}`;
    const res = await ServerOperationScopeManager.Instance.RunWithAuthority(
        {
            operationKey: GRAPH_PROPOSAL_AI_REVIEW_STAMP_OPERATION,
            source: 'ServerEngine',
            allowedEntities: [PROPOSAL_LEDGER_ENTITY],
            userId: contextUser.ID,
        },
        () =>
            rv.RunView<MJAIAgentLearningCycleProposalEntity>(
                {
                    EntityName: PROPOSAL_LEDGER_ENTITY,
                    ExtraFilter: filter,
                    OrderBy: '__mj_CreatedAt ASC, ID ASC',
                    MaxRows: caps.EffectiveBatchSize,
                    ResultType: 'entity_object',
                    BypassCache: true,
                },
                contextUser,
            ),
    );
    if (!res.Success) {
        throw new Error(`RunCanonProposalReviewBatch failed loading pending proposals: ${res.ErrorMessage ?? 'unknown error'}`);
    }
    const rows = res.Results ?? [];
    const lastRow = rows.length > 0 ? rows[rows.length - 1] : null;
    const lastCreated = lastRow?.__mj_CreatedAt ? new Date(lastRow.__mj_CreatedAt) : null;
    const nextKeysetCursor =
        lastRow?.ID && lastCreated && !Number.isNaN(lastCreated.getTime())
            ? { CreatedAtIso: lastCreated.toISOString(), ID: lastRow.ID }
            : null;
    const totalRemainingInCursor =
        typeof res.TotalRowCount === 'number' && res.TotalRowCount >= rows.length ? res.TotalRowCount : rows.length;
    return {
        Proposals: rows,
        SkippedItems: [],
        PendingRemainingCount: Math.max(0, totalRemainingInCursor - rows.length),
        NextKeysetCursor: nextKeysetCursor,
    };
}

async function computeReadOnlyAutonomySuggestions(
    graphIds: readonly string[],
    maxHistoryRows: number,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{ readonly Suggestions: DecisionClassAutonomySuggestion[]; readonly Truncated: boolean }> {
    // Delegate to LoadCanonSettledAgreementHistory + AggregatePerGraphDecisionClassAgreement
    // so Fleet View and the AI review batch advisor share identical history and thresholds.
    const history = await LoadCanonSettledAgreementHistory({
        GraphIDs: graphIds,
        HistoryLimitPerGraph: maxHistoryRows,
        ContextUser: contextUser,
        Provider: provider,
    });
    const suggestions: DecisionClassAutonomySuggestion[] = [];
    for (const gid of graphIds) {
        const summaries = await AggregatePerGraphDecisionClassAgreement({
            GraphID: gid,
            ConfiguredClasses: history.ClassesByGraph.Get(gid) ?? [],
            SettledProposals: history.ProposalsByGraph.Get(gid) ?? [],
            HumanSettledRequestIds: history.HumanSettledRequestIds,
            ConceptTypeById: history.ConceptTypeById,
            Thresholds: history.Thresholds,
            ContextUser: contextUser,
            Provider: provider,
        });
        suggestions.push(...summaries.map((s) => s.Suggestion));
    }
    return { Suggestions: suggestions, Truncated: history.TruncatedGraphIds.Size > 0 };
}
