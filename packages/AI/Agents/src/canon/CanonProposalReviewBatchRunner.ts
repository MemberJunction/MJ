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
    ResolveIndependentReviewerModelSelection, ReviewCanonProposalWithAI,
    type ICanonAIReviewerModel, type ReviewCanonProposalWithAIResult,
} from './CanonProposalAIReviewer';
import {
    AcquireCanonProposalReviewClaim, CountAuthoritativePendingReviewProposals,
    CountExcludedUnreviewedProposals, ExecuteCanonProvisionalExpiryStage, IsProposalActivelyClaimedForReview,
    LoadProposalDependentsForReview, LoadProposalEvidenceLinksForReview, ReadCanonReviewBatchCaps,
    ReadCanonReviewRotationCursor, RecordFailedCanonReviewAttemptOnProposal,
    ReleaseCanonProposalReviewClaim, SaveCanonReviewRotationCursor,
    type CanonProposalReviewBatchCaps, type CanonReviewKeysetCursor,
} from './CanonProposalReviewBatchHelpers';
import { LearningPromptExecutionError } from '../learning/CanonLearningPromptUtils';
import {
    BuildKeysetAfterClause, ExtractBoundaryCursorFromRows, MaxScanCursor, NormalizeCursorTimestampString,
} from '../learning/CanonDreamingD61Screener';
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
    readonly ConcurrentlySettled?: boolean;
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
                throw new CanonGovernanceError('INVALID_PROPOSAL_STATE', `ResetFailedCanonProposalReview: proposal '${trimmedId}' is already reviewed or not 'Awaiting Approval' (Status='${locked?.Status ?? 'unknown'}').`);
            }
            if (locked.AIReviewState !== 'Failed' && Math.max(0, Number(locked.AIReviewAttemptCount ?? 0)) === 0) {
                throw new CanonGovernanceError('INVALID_PROPOSAL_STATE', `ResetFailedCanonProposalReview: proposal '${trimmedId}' is not in Failed/retrying state (AIReviewState='${String(locked.AIReviewState ?? 'Pending')}', AIReviewAttemptCount=${String(locked.AIReviewAttemptCount ?? 0)}).`);
            }
            if (IsProposalActivelyClaimedForReview({ ID: trimmedId, AIReviewState: locked.AIReviewState, AIReviewLastError: locked.AIReviewLastError }, resolvedProvider, Date.now())) {
                throw new CanonGovernanceError('INVALID_PROPOSAL_STATE', `ResetFailedCanonProposalReview: proposal '${trimmedId}' holds an active review lease; refusing to reset mid-review.`);
            }
        } else {
            if (entity.Status !== 'Awaiting Approval' || entity.AIReviewedAt != null) {
                throw new CanonGovernanceError('INVALID_PROPOSAL_STATE', `ResetFailedCanonProposalReview: proposal '${trimmedId}' is already reviewed or not 'Awaiting Approval' (Status='${entity.Status}').`);
            }
            if (entity.AIReviewState !== 'Failed' && Math.max(0, Number(entity.AIReviewAttemptCount ?? 0)) === 0) {
                throw new CanonGovernanceError('INVALID_PROPOSAL_STATE', `ResetFailedCanonProposalReview: proposal '${trimmedId}' is not in Failed/retrying state (AIReviewState='${String(entity.AIReviewState ?? 'Pending')}', AIReviewAttemptCount=${String(entity.AIReviewAttemptCount ?? 0)}).`);
            }
            if (IsProposalActivelyClaimedForReview(entity, resolvedProvider, Date.now())) {
                throw new CanonGovernanceError('INVALID_PROPOSAL_STATE', `ResetFailedCanonProposalReview: proposal '${trimmedId}' holds an active review lease; refusing to reset mid-review.`);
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

    const runAIReview = params.RunAIReview !== false;
    const runProvisionalExpiry = params.RunProvisionalExpiry !== false;
    const autoPromote = params.AutoPromote !== false;
    const now = params.Now ?? new Date();

    if (uniqueGraphIds.length === 0) {
        // Opus R13-M4 / Astra R13-M9: Even on deployments with zero active Canon graphs, still
        // run the independently authorized graphless Provisional note expiry sweep when enabled.
        if (runProvisionalExpiry && provider.EntityByName?.('MJ: AI Agent Notes')) {
            const noteExpiry = await ExecuteCanonProvisionalExpiryStage([], now, caps.MaxExpiryPagesPerGraph, contextUser, provider, params.AbortSignal);
            return { ...buildEmptyBatchResult(caps), ExpiredProvisionalResults: noteExpiry.Results, ExpiryErrors: noteExpiry.Errors };
        }
        return buildEmptyBatchResult(caps);
    }

    await verifyBatchCallerAuthorizationAndModel(uniqueGraphIds, params, contextUser, provider);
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

    let expiryOutcome: {
        readonly Results: ExpiredProvisionalProcessingResult[];
        readonly Errors: CanonProposalReviewExpiryError[];
    };
    let autonomy: Awaited<ReturnType<typeof computeReadOnlyAutonomySuggestions>>;
    try {
        expiryOutcome = runProvisionalExpiry
            ? await ExecuteCanonProvisionalExpiryStage(
                  uniqueGraphIds,
                  now,
                  caps.MaxExpiryPagesPerGraph,
                  contextUser,
                  provider,
                  params.AbortSignal,
              )
            : { Results: [] as ExpiredProvisionalProcessingResult[], Errors: [] as CanonProposalReviewExpiryError[] };

        autonomy = await computeReadOnlyAutonomySuggestions(uniqueGraphIds, caps.MaxAutonomyHistoryRows, contextUser, provider);
    } catch (postReviewErr: unknown) {
        // Astra R5-H11: Never lose reviewOutcome spend when a later expiry or autonomy stage throws!
        if (reviewOutcome.TotalCostUSD > 0 || reviewOutcome.StoppedForUnknownCost) {
            if (postReviewErr instanceof CanonGovernanceError && postReviewErr.Code === 'CANCELLED') {
                const combined = Math.round((reviewOutcome.TotalCostUSD + (postReviewErr.AccruedCostUSD ?? 0)) * 1_000_000) / 1_000_000;
                throw new CanonGovernanceError(
                    'CANCELLED',
                    postReviewErr.message,
                    postReviewErr.SafeMessage,
                    combined,
                    reviewOutcome.StoppedForUnknownCost || postReviewErr.HasUnknownCost === true || undefined,
                );
            }
            const detail = postReviewErr instanceof Error ? postReviewErr.message : String(postReviewErr);
            throw new LearningPromptExecutionError(detail, {
                CostUSD: reviewOutcome.TotalCostUSD,
                HasUnknownCost: reviewOutcome.StoppedForUnknownCost,
            });
        }
        throw postReviewErr;
    }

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
        const configuredIds = await GetConfiguredCanonReviewerModelIDs(contextUser, { Provider: provider });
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
        : await CountExcludedUnreviewedProposals(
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
    let retryableFailedCount = 0;
    let attemptCapReachedCount = 0;
    let credentialSkippedCount = 0;
    let totalCostUSD = 0;
    let stoppedAtCostCap = false;
    let stoppedForUnknownCost = false;
    let deferredForBudgetCount = 0;
    let remainingBeyondLoaded = 0;
    let activeClaimSkippedCount = 0;
    let claimErrorCount = 0;
    const savedRotationCursor = input.SingleProposalID ? null : ReadCanonReviewRotationCursor(input.Provider, input.GraphIDs);
    let keysetCursor: CanonReviewKeysetCursor | null = savedRotationCursor;
    let lastRotatedCursor: CanonReviewKeysetCursor | null = savedRotationCursor;
    const hasBudgetCap = typeof input.MaxCostUSD === 'number' && Number.isFinite(input.MaxCostUSD);
    const maxPages = input.SingleProposalID ? 1 : MAX_CREDENTIAL_SKIP_SCAN_PAGES;
    const batchWallStartMs = Date.now();
    // Astra R5-H9 / Opus R5-M4: Advance clock dynamically with real wall time during long batches.
    const currentClock = (): Date => new Date(input.Now.getTime() + Math.max(0, Date.now() - batchWallStartMs));
    const cursorForProposal = (p: MJAIAgentLearningCycleProposalEntity): CanonReviewKeysetCursor | null => {
        const iso = NormalizeCursorTimestampString((p as { __mj_CreatedAt?: Date | string | null }).__mj_CreatedAt);
        return iso && p.ID ? { CreatedAtIso: iso, ID: p.ID, SameMsIDs: [p.ID] } : null;
    };
    const loadPageWithCostGuard = async (cursor: CanonReviewKeysetCursor | null) => {
        try {
            return await loadPendingProposalsForReview(
                input.GraphIDs, allowedGraphSet, input.GraphsEntityID, input.SingleProposalID,
                input.Caps, input.ContextUser, input.Provider, cursor,
            );
        } catch (loadErr: unknown) {
            if (loadErr instanceof CanonGovernanceError) throw loadErr;
            if (totalCostUSD > 0 || stoppedForUnknownCost) {
                throw new LearningPromptExecutionError(
                    loadErr instanceof Error ? loadErr.message : String(loadErr),
                    { CostUSD: Math.round(totalCostUSD * 1_000_000) / 1_000_000, HasUnknownCost: stoppedForUnknownCost },
                );
            }
            throw loadErr;
        }
    };

    for (let page = 0; page < maxPages; page++) {
        let loaded = await loadPageWithCostGuard(keysetCursor);
        if (page === 0 && savedRotationCursor && loaded.Proposals.length === 0 && !input.SingleProposalID) {
            SaveCanonReviewRotationCursor(input.Provider, input.GraphIDs, null);
            keysetCursor = null;
            // Astra R7-M8: Reset lastRotatedCursor on wraparound so MaxScanCursor cannot preserve the obsolete tail!
            lastRotatedCursor = null;
            loaded = await loadPageWithCostGuard(null);
        }
        skippedItems.push(...loaded.SkippedItems);
        remainingBeyondLoaded = loaded.PendingRemainingCount;
        const pageProposals = loaded.Proposals.filter((p) => !seenProposalIds.Has(p.ID));
        if (pageProposals.length === 0) break;
        keysetCursor = loaded.NextKeysetCursor;
        let pageCredentialSkips = 0;
        let pageClaimErrors = 0;

        for (let idx = 0; idx < pageProposals.length; idx++) {
            const proposal = pageProposals[idx];
            seenProposalIds.Add(proposal.ID);
            if (input.AbortSignal?.aborted) {
                throw new CanonGovernanceError(
                    'CANCELLED', 'RunCanonProposalReviewBatch cancelled by AbortSignal.', undefined,
                    totalCostUSD > 0 ? Math.round(totalCostUSD * 1_000_000) / 1_000_000 : undefined,
                    stoppedForUnknownCost || undefined,
                );
            }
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
                skippedItems.push({ ProposalID: proposal.ID, GraphID: graphId, Reason: 'Proposal has no valid target graph within the authorized GraphIDs scope (Finding 729).' });
                continue;
            }
            const priorAttempts = Math.max(0, Math.floor(Number(proposal.AIReviewAttemptCount ?? 0)));
            if (proposal.AIReviewState === 'Failed' || priorAttempts >= input.Caps.MaxReviewAttempts) {
                skippedItems.push({ ProposalID: proposal.ID, GraphID: graphId, Reason: `Review attempt cap reached (${priorAttempts}/${input.Caps.MaxReviewAttempts}); marked Failed (Finding 755).` });
                continue;
            }
            const liveNow = currentClock();
            if (IsProposalActivelyClaimedForReview(proposal, input.Provider, liveNow.getTime())) {
                activeClaimSkippedCount++;
                skippedItems.push({ ProposalID: proposal.ID, GraphID: graphId, Reason: `Proposal '${proposal.ID}' is actively claimed by another concurrent AI reviewer (Astra R4-M8).` });
                continue;
            }

            let outcome: Awaited<ReturnType<typeof processSingleProposalInBatch>>;
            try {
                outcome = await processSingleProposalInBatch({
                    Proposal: proposal, GraphID: graphId, PriorAttempts: priorAttempts,
                    ExplicitReviewerModelID: input.ExplicitReviewerModelID, ReviewerModel: input.ReviewerModel,
                    AutoPromote: input.AutoPromote, Now: liveNow, CurrentClock: currentClock, Caps: input.Caps,
                    ContextUser: input.ContextUser, Provider: input.Provider, AbortSignal: input.AbortSignal,
                });
            } catch (procErr: unknown) {
                if (procErr instanceof CanonGovernanceError && procErr.Code === 'CANCELLED') {
                    const combined = Math.round((totalCostUSD + (procErr.AccruedCostUSD ?? 0)) * 1_000_000) / 1_000_000;
                    throw new CanonGovernanceError(
                        'CANCELLED',
                        procErr.message,
                        procErr.SafeMessage,
                        combined > 0 ? combined : undefined,
                        stoppedForUnknownCost || procErr.HasUnknownCost === true || undefined,
                    );
                }
                if (totalCostUSD > 0 || stoppedForUnknownCost) {
                    const detail = procErr instanceof Error ? procErr.message : String(procErr);
                    throw new LearningPromptExecutionError(detail, {
                        CostUSD: Math.round(totalCostUSD * 1_000_000) / 1_000_000,
                        HasUnknownCost: stoppedForUnknownCost,
                    });
                }
                throw procErr;
            }
            // Opus R5-L3 / Astra R6-M5: Merge SameMsIDs into rotation cursor ONLY past processed/credential-skipped rows.
            lastRotatedCursor = MaxScanCursor(lastRotatedCursor, cursorForProposal(proposal));
            if ('Skipped' in outcome) {
                if (outcome.ClaimedByOtherWorker) activeClaimSkippedCount++;
                if (outcome.ClaimError) {
                    claimErrorCount++;
                    pageClaimErrors++;
                }
                skippedItems.push({ ProposalID: proposal.ID, GraphID: graphId, Reason: outcome.Reason });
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
                } else if (!outcome.ConcurrentlySettled) {
                    failedCount++;
                    if (outcome.AttemptCapReached) attemptCapReachedCount++;
                    else retryableFailedCount++;
                }
                deferredForBudgetCount += pageProposals.length - (idx + 1);
                break;
            }
            if (outcome.Success) {
                reviewedCount++;
                if (outcome.AutoPromoted) autoPromotedCount++;
            } else if (!outcome.ConcurrentlySettled) {
                failedCount++;
                if (outcome.AttemptCapReached) attemptCapReachedCount++;
                else retryableFailedCount++;
            }
        }

        if (
            stoppedAtCostCap ||
            stoppedForUnknownCost ||
            remainingBeyondLoaded === 0 ||
            (pageCredentialSkips === 0 && pageClaimErrors === 0) ||
            reviewedCount + failedCount >= input.Caps.EffectiveBatchSize
        ) {
            break;
        }
    }

    if (!input.SingleProposalID) {
        if (
            (credentialSkippedCount > 0 || claimErrorCount > 0 || savedRotationCursor !== null) &&
            (remainingBeyondLoaded > 0 || deferredForBudgetCount > 0) &&
            lastRotatedCursor
        ) {
            SaveCanonReviewRotationCursor(input.Provider, input.GraphIDs, lastRotatedCursor);
        } else if (remainingBeyondLoaded === 0 && deferredForBudgetCount === 0) {
            SaveCanonReviewRotationCursor(input.Provider, input.GraphIDs, null);
        }
    }

    // Astra R5-M3 / R6-M6 / R7-M7,M9 / Opus R7-M1: Include retryable + claim-error skips and share exact eligibility predicate in full-scope count.
    const fallbackPendingRemaining =
        remainingBeyondLoaded + deferredForBudgetCount + credentialSkippedCount + activeClaimSkippedCount + claimErrorCount + retryableFailedCount;
    const needsAuthoritativeFullScopeCount =
        !input.SingleProposalID &&
        (savedRotationCursor !== null || activeClaimSkippedCount > 0 || claimErrorCount > 0 || retryableFailedCount > 0);
    const authoritativePendingRemaining = needsAuthoritativeFullScopeCount
        ? await CountAuthoritativePendingReviewProposals(
              input.GraphIDs, input.GraphsEntityID, input.Caps.MaxReviewAttempts, input.ContextUser, input.Provider,
          )
        : null;

    return {
        ReviewedCount: reviewedCount,
        AutoPromotedCount: autoPromotedCount,
        FailedCount: failedCount,
        AttemptCapReachedCount: attemptCapReachedCount,
        PendingRemainingCount:
            authoritativePendingRemaining !== null ? authoritativePendingRemaining : fallbackPendingRemaining,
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
    readonly CurrentClock: () => Date;
    readonly Caps: CanonProposalReviewBatchCaps;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
    readonly AbortSignal?: AbortSignal;
}): Promise<
    | CanonProposalReviewBatchItemOutcome
    | { readonly Skipped: true; readonly Reason: string; readonly CredentialUnavailable?: boolean; readonly ClaimedByOtherWorker?: boolean; readonly ClaimError?: boolean }
> {
    const { Proposal: proposal, GraphID: graphId, Caps: caps, ContextUser: contextUser, Provider: provider } = input;
    AssertCanonOperationNotAborted(input.AbortSignal, 'RunCanonProposalReviewBatch');
    // Opus R6-M6 / R7-M1 / Astra R7-M7: Isolate per-proposal claim failures as retryable skips that advance rotation & recount backlog.
    let claim: Awaited<ReturnType<typeof AcquireCanonProposalReviewClaim>>;
    try {
        claim = await AcquireCanonProposalReviewClaim(proposal.ID, input.Now, contextUser, provider, caps.MaxReviewAttempts);
    } catch (claimErr: unknown) {
        if (claimErr instanceof CanonGovernanceError && claimErr.Code === 'CANCELLED') throw claimErr;
        if (input.AbortSignal?.aborted) AssertCanonOperationNotAborted(input.AbortSignal, 'RunCanonProposalReviewBatch');
        const claimMsg = claimErr instanceof Error ? claimErr.message : String(claimErr);
        LogError(`RunCanonProposalReviewBatch: failed acquiring claim on proposal '${proposal.ID}': ${claimMsg}`);
        return { Skipped: true, ClaimError: true, Reason: `Unable to claim proposal '${proposal.ID}' for AI review: ${claimMsg}` };
    }
    if (!claim.Acquired) {
        return {
            Skipped: true,
            ClaimedByOtherWorker: true,
            Reason: claim.SkipReason ?? `Proposal '${proposal.ID}' is already claimed by another concurrent reviewer.`,
        };
    }
    const expectedClaimToken = claim.DurableClaimWritten ? claim.Token : undefined;
    let clearDurableClaimInFinally = true;
    let reviewResult: ReviewCanonProposalWithAIResult;
    try {
        const reviewerSelection =
            input.ReviewerModel && input.ExplicitReviewerModelID
                ? { ModelID: input.ExplicitReviewerModelID, VendorID: null }
                : await ResolveIndependentReviewerModelSelection(proposal.ProposingModelID, contextUser, {
                      Provider: provider, ExplicitReviewerModelID: input.ExplicitReviewerModelID,
                  });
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
        reviewResult = await ReviewCanonProposalWithAI({
            Proposal: proposal, GraphID: graphId, ReviewerModelID: reviewerSelection.ModelID,
            ReviewerVendorID: reviewerSelection.VendorID,
            TargetSummary: `${proposal.ProposalType}: ${proposal.Title}`,
            EvidenceLinks: evidenceResult.Links, EvidenceLinksTruncated: evidenceResult.Truncated,
            TotalEvidenceLinksCount: evidenceResult.TotalCount, ExcerptsWithheld: evidenceResult.ExcerptsWithheld,
            ExcerptsWithheldReason: evidenceResult.ExcerptsWithheldReason,
            Dependents: dependentsResult.Dependents, DependentsTruncated: dependentsResult.Truncated,
            TotalDependentsCount: dependentsResult.TotalCount, ReviewerModel: input.ReviewerModel,
            ReviewedAt: input.Now, AutoPromoteAfterReview: false, AbortSignal: input.AbortSignal,
            ContextUser: contextUser, Provider: provider, ExpectedClaimToken: expectedClaimToken,
            ClaimNow: input.CurrentClock,
        });
        clearDurableClaimInFinally = false;
    } catch (err: unknown) {
        if (err instanceof CanonGovernanceError && err.Code === 'CANCELLED') throw err;
        const isBlindFailure = err instanceof BlindCalibrationReviewError;
        const promptExecuted = err instanceof LearningPromptExecutionError || (err instanceof BlindCalibrationReviewError && err.PromptExecuted);
        const failureCostUSD = err instanceof LearningPromptExecutionError ? err.CostUSD : err instanceof BlindCalibrationReviewError ? err.CostUSD ?? null : null;
        if (input.AbortSignal?.aborted) {
            throw new CanonGovernanceError(
                'CANCELLED',
                err instanceof Error ? err.message : 'RunCanonProposalReviewBatch cancelled by AbortSignal.',
                'RunCanonProposalReviewBatch cancelled by AbortSignal.',
                failureCostUSD ?? undefined,
                (promptExecuted && failureCostUSD === null) || undefined,
            );
        }
        if (
            err instanceof NoCredentialedReviewerModelError ||
            (err instanceof CanonGovernanceError && err.Code === 'PROVIDER_MODEL_BINDING_UNSUPPORTED')
        ) {
            return { Skipped: true, CredentialUnavailable: true, Reason: err.message };
        }
        const rawMsg = err instanceof Error ? err.message : String(err);
        const clientSafeMsg = isBlindFailure ? BLIND_SAMPLE_REVIEW_FAILURE_MESSAGE : rawMsg;
        const serverDiagnostic = isBlindFailure ? `${BLIND_SAMPLE_REVIEW_FAILURE_MESSAGE} [server diagnostic: ${err.CauseDetail}]` : rawMsg;
        LogError(`RunCanonProposalReviewBatch: failed reviewing proposal '${proposal.ID}': ${serverDiagnostic}`);
        // Astra R7-M10 / Opus R7-L2: Keep durable claim cleanup active until failed-attempt state actually
        // persists, and preserve the current prompt call's spend/unknown-cost flag if cancelled mid-record!
        let recorded: Awaited<ReturnType<typeof RecordFailedCanonReviewAttemptOnProposal>>;
        try {
            recorded = await RecordFailedCanonReviewAttemptOnProposal({
                ProposalID: proposal.ID, FallbackPriorAttempts: input.PriorAttempts, MaxAttempts: caps.MaxReviewAttempts,
                ErrorMessage: clientSafeMsg, BlindFailureMessage: BLIND_SAMPLE_REVIEW_FAILURE_MESSAGE,
                IsBlindFailure: isBlindFailure, ContextUser: contextUser, Provider: provider, AbortSignal: input.AbortSignal,
                ExpectedClaimToken: expectedClaimToken, ClaimNow: input.CurrentClock,
            });
        } catch (recErr: unknown) {
            if (input.AbortSignal?.aborted || (recErr instanceof CanonGovernanceError && recErr.Code === 'CANCELLED')) {
                const recMsg = recErr instanceof Error ? recErr.message : 'RunCanonProposalReviewBatch cancelled by AbortSignal.';
                throw new CanonGovernanceError(
                    'CANCELLED', recMsg, 'RunCanonProposalReviewBatch cancelled by AbortSignal.',
                    failureCostUSD ?? undefined, (promptExecuted && failureCostUSD === null) || undefined,
                );
            }
            throw recErr;
        }
        if (!recorded.SaveError) {
            clearDurableClaimInFinally = false;
        }
        return {
            ProposalID: proposal.ID, GraphID: graphId, Success: false, Decision: null, AutoPromoted: false, TargetStatus: null,
            AttemptCount: recorded.AttemptCount, AttemptCapReached: recorded.CapReached, ConcurrentlySettled: recorded.ConcurrentlySettled === true,
            CostUSD: failureCostUSD, PromptExecuted: promptExecuted,
            ErrorMessage: recorded.SaveError ? `${clientSafeMsg} (attempt state save failed: ${recorded.SaveError})` : clientSafeMsg,
        };
    } finally {
        await ReleaseCanonProposalReviewClaim(claim, proposal.ID, clearDurableClaimInFinally, contextUser, provider);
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
        if (input.AbortSignal?.aborted) {
            throw new CanonGovernanceError(
                'CANCELLED',
                `RunCanonProposalReviewBatch cancelled before auto-promotion on proposal '${proposal.ID}'.`,
                'RunCanonProposalReviewBatch cancelled by AbortSignal.',
                reviewResult.CostUSD ?? undefined,
                reviewResult.CostUSD == null,
            );
        }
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

// Attempt-failure recording and diagnostic counts delegated to CanonProposalReviewBatchHelpers / CanonProposalReviewClaims.

async function loadPendingProposalsForReview(
    graphIds: readonly string[],
    allowedGraphSet: UUIDSet,
    graphsEntityId: string | null,
    singleProposalId: string | null,
    caps: CanonProposalReviewBatchCaps,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    keysetCursor: CanonReviewKeysetCursor | null = null,
): Promise<{
    readonly Proposals: MJAIAgentLearningCycleProposalEntity[];
    readonly SkippedItems: CanonProposalReviewBatchSkippedItem[];
    readonly PendingRemainingCount: number;
    readonly NextKeysetCursor: CanonReviewKeysetCursor | null;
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
    const cursorClause = BuildKeysetAfterClause(keysetCursor, '__mj_CreatedAt');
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
    const nextKeysetCursor = MaxScanCursor(
        keysetCursor,
        ExtractBoundaryCursorFromRows(rows, '__mj_CreatedAt'),
    );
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
    const history = await LoadCanonSettledAgreementHistory({
        GraphIDs: graphIds, HistoryLimitPerGraph: maxHistoryRows, ContextUser: contextUser, Provider: provider,
    });
    const suggestions: DecisionClassAutonomySuggestion[] = [];
    for (const gid of graphIds) {
        const summaries = await AggregatePerGraphDecisionClassAgreement({
            GraphID: gid, ConfiguredClasses: history.ClassesByGraph.Get(gid) ?? [],
            SettledProposals: history.ProposalsByGraph.Get(gid) ?? [],
            HumanSettledRequestIds: history.HumanSettledRequestIds,
            ConceptTypeById: history.ConceptTypeById, Thresholds: history.Thresholds,
            ContextUser: contextUser, Provider: provider,
        });
        suggestions.push(...summaries.map((s) => s.Suggestion));
    }
    return { Suggestions: suggestions, Truncated: history.TruncatedGraphIds.Size > 0 };
}
