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
    ApplyAutomaticProposalPromotion, ComputeDecisionClassAutonomySuggestionsFromSettings,
    EvaluateHumanAIAgreement, FormatDecisionClassKey, GRAPH_PROPOSAL_AI_REVIEW_STAMP_OPERATION,
    GRAPH_PROPOSAL_REVIEW_RESET_OPERATION, GraphEngine, LockAndReadProposalRowInTx,
    ProcessExpiredProvisionalProposals, PROPOSAL_LEDGER_ENTITY, RunWithInMemoryProposalLock,
    type AutomaticProposalPromotionResult, type DecisionClassAgreementRecord,
    type DecisionClassAutonomySuggestion, type ExpiredProvisionalProcessingResult,
    type MJAIAgentLearningCycleProposalEntity, type MJGraphDecisionClassEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    BLIND_SAMPLE_REVIEW_FAILURE_MESSAGE, BlindCalibrationReviewError,
    GetConfiguredCanonReviewerModelIDs, ResolveIndependentReviewerModelID, ReviewCanonProposalWithAI,
    type ICanonAIReviewerModel, type ReviewCanonProposalWithAIResult,
} from './CanonProposalAIReviewer';
import {
    LoadConceptTypesById, LoadHumanSettledRequestIds, LoadProposalDependentsForReview,
    LoadProposalEvidenceLinksForReview, ReadCanonReviewBatchCaps, type CanonProposalReviewBatchCaps,
} from './CanonProposalReviewBatchHelpers';

const GRAPHS_ENTITY = 'MJ: Graphs';
const GRAPH_DECISION_CLASSES_ENTITY = 'MJ: Graph Decision Classes';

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
): Promise<{ readonly ProposalID: string; readonly Reset: boolean }> {
    const trimmedId = (proposalId ?? '').trim();
    if (!trimmedId) {
        throw new Error('ResetFailedCanonProposalReview: proposalId is required.');
    }
    const resolvedProvider = resolveBatchProvider({ Provider: provider, ContextUser: contextUser });
    const graphsEntityId = resolvedProvider.EntityByName?.(GRAPHS_ENTITY)?.ID ?? null;

    const entity = await resolvedProvider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, contextUser);
    if (!(await entity.InnerLoad(CompositeKey.FromID(trimmedId)))) { // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
        throw new Error(`ResetFailedCanonProposalReview: proposal '${trimmedId}' not found or unreadable.`);
    }
    const graphId = extractAuthoritativeProposalGraphId(entity, graphsEntityId);
    const isOwner = contextUser.Type?.trim().toLowerCase() === 'owner';
    if (!isOwner) {
        if (!graphId) {
            throw new Error(
                `ResetFailedCanonProposalReview: proposal '${trimmedId}' has no authoritative graph scope; Owner permission required (Finding 756).`,
            );
        }
        const canApprove = await GraphEngine.Instance.CanUserApproveGraph(contextUser, graphId, resolvedProvider);
        if (!canApprove) {
            throw new Error(
                `ResetFailedCanonProposalReview: user '${contextUser.Name || contextUser.ID}' lacks Owner or Approve permission on graph '${graphId}' (Finding 756).`,
            );
        }
    }

    const doReset = async (): Promise<void> => {
        if (typeof (resolvedProvider as { ExecuteSQL?: unknown }).ExecuteSQL === 'function') {
            const locked = await LockAndReadProposalRowInTx(trimmedId, contextUser, resolvedProvider, 'AI review reset');
            if (locked.Status !== 'Awaiting Approval' || locked.AIReviewedAt != null) {
                throw new Error(
                    `ResetFailedCanonProposalReview: proposal '${trimmedId}' is already reviewed or not 'Awaiting Approval' (Status='${locked.Status}').`,
                );
            }
        } else if (entity.Status !== 'Awaiting Approval' || entity.AIReviewedAt != null) {
            throw new Error(
                `ResetFailedCanonProposalReview: proposal '${trimmedId}' is already reviewed or not 'Awaiting Approval' (Status='${entity.Status}').`,
            );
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
          })
        : {
              ReviewedCount: 0, AutoPromotedCount: 0, FailedCount: 0, AttemptCapReachedCount: 0,
              PendingRemainingCount: 0, NonGraphScopeCount: 0, FailedReviewCount: 0,
              Items: [] as CanonProposalReviewBatchItemOutcome[], SkippedItems: [] as CanonProposalReviewBatchSkippedItem[],
          };

    const expiryOutcome = runProvisionalExpiry
        ? await executeProvisionalExpiryStage(uniqueGraphIds, now, caps.MaxExpiryPagesPerGraph, contextUser, provider)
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
    };
}

function buildEmptyBatchResult(caps: CanonProposalReviewBatchCaps): RunCanonProposalReviewBatchResult {
    return {
        ReviewedCount: 0, AutoPromotedCount: 0, FailedCount: 0, SkippedCount: 0,
        AttemptCapReachedCount: 0, PendingRemainingCount: 0, NonGraphScopeCount: 0, FailedReviewCount: 0,
        CapsApplied: caps, AutonomyHistoryTruncated: false,
        Items: [], SkippedItems: [], ExpiredProvisionalResults: [], ExpiryErrors: [], AutonomySuggestions: [],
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
            throw new Error(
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
}): Promise<{
    readonly ReviewedCount: number;
    readonly AutoPromotedCount: number;
    readonly FailedCount: number;
    readonly AttemptCapReachedCount: number;
    readonly PendingRemainingCount: number;
    readonly NonGraphScopeCount: number;
    readonly FailedReviewCount: number;
    readonly Items: CanonProposalReviewBatchItemOutcome[];
    readonly SkippedItems: CanonProposalReviewBatchSkippedItem[];
}> {
    const allowedGraphSet = new UUIDSet(input.GraphIDs);
    const loaded = await loadPendingProposalsForReview(
        input.GraphIDs,
        allowedGraphSet,
        input.GraphsEntityID,
        input.SingleProposalID,
        input.Caps,
        input.ContextUser,
        input.Provider,
    );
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
    const skippedItems: CanonProposalReviewBatchSkippedItem[] = [...loaded.SkippedItems];
    let reviewedCount = 0;
    let autoPromotedCount = 0;
    let failedCount = 0;
    let attemptCapReachedCount = 0;

    for (const proposal of loaded.Proposals) {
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
        });
        items.push(outcome);
        if (outcome.Success) {
            reviewedCount++;
            if (outcome.AutoPromoted) autoPromotedCount++;
        } else {
            failedCount++;
            if (outcome.AttemptCapReached) attemptCapReachedCount++;
        }
    }

    return {
        ReviewedCount: reviewedCount,
        AutoPromotedCount: autoPromotedCount,
        FailedCount: failedCount,
        AttemptCapReachedCount: attemptCapReachedCount,
        PendingRemainingCount: loaded.PendingRemainingCount,
        NonGraphScopeCount: diagnosticCounts.NonGraphScopeCount,
        FailedReviewCount: diagnosticCounts.FailedReviewCount + attemptCapReachedCount,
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
}): Promise<CanonProposalReviewBatchItemOutcome> {
    const { Proposal: proposal, GraphID: graphId, Caps: caps, ContextUser: contextUser, Provider: provider } = input;
    let reviewResult: ReviewCanonProposalWithAIResult;
    try {
        const reviewerModelId =
            input.ExplicitReviewerModelID ||
            (await ResolveIndependentReviewerModelID(proposal.ProposingModelID, contextUser));
        const [evidenceResult, dependentsResult] = await Promise.all([
            LoadProposalEvidenceLinksForReview(proposal.ID, caps.MaxEvidenceLinks, contextUser, provider, {
                TargetGraphID: graphId,
                ProposerUserID: proposal.UserID,
            }),
            LoadProposalDependentsForReview(proposal, caps.MaxDependents, contextUser, provider, graphId),
        ]);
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
            ContextUser: contextUser,
            Provider: provider,
        });
    } catch (err: unknown) {
        const isBlindFailure = err instanceof BlindCalibrationReviewError;
        const rawMsg = err instanceof Error ? err.message : String(err);
        // Findings 836, 879, 907: never persist raw prompt-runner error text or confidence values on blind items,
        // while still logging CauseDetail on the server for operator diagnostics.
        const clientSafeMsg = isBlindFailure ? BLIND_SAMPLE_REVIEW_FAILURE_MESSAGE : rawMsg;
        const serverDiagnostic = isBlindFailure
            ? `${BLIND_SAMPLE_REVIEW_FAILURE_MESSAGE} [server diagnostic: ${err.CauseDetail}]`
            : rawMsg;
        LogError(`RunCanonProposalReviewBatch: failed reviewing proposal '${proposal.ID}': ${serverDiagnostic}`);
        const recorded = await recordFailedReviewAttemptOnProposal(
            proposal.ID,
            input.PriorAttempts,
            caps.MaxReviewAttempts,
            clientSafeMsg,
            contextUser,
            provider,
            isBlindFailure,
        );
        return {
            ProposalID: proposal.ID,
            GraphID: graphId,
            Success: false,
            Decision: null,
            AutoPromoted: false,
            TargetStatus: null,
            AttemptCount: recorded.AttemptCount,
            AttemptCapReached: recorded.CapReached,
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
        ...(autoPromotionError ? { AutoPromotionError: autoPromotionError } : {}),
    };
}

async function executeProvisionalExpiryStage(
    uniqueGraphIds: readonly string[],
    now: Date,
    maxExpiryPagesPerGraph: number,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{ readonly Results: ExpiredProvisionalProcessingResult[]; readonly Errors: CanonProposalReviewExpiryError[] }> {
    const results: ExpiredProvisionalProcessingResult[] = [];
    const errors: CanonProposalReviewExpiryError[] = [];
    for (const gid of uniqueGraphIds) {
        try {
            // Findings 783, 833 & 869: drain HasMore across pages up to the configured setting cap,
            // avoiding duplicate page-cap error when paging stops due to a non-advancing StartRow.
            let startRow = 0;
            let checkedTotal = 0;
            let expiredTotal = 0;
            let skippedTotal = 0;
            let maxRowsCap = 100;
            let hasMore = false;
            let stoppedOnNoAdvance = false;
            const raisedProposalIDs: string[] = [];
            const raisedApprovalRequestIDs: string[] = [];

            for (let pageIndex = 0; pageIndex < maxExpiryPagesPerGraph; pageIndex++) {
                const pageRes = await ProcessExpiredProvisionalProposals(gid, contextUser, provider, {
                    Now: now,
                    StartRow: startRow,
                });
                checkedTotal += pageRes.CheckedCount;
                expiredTotal += pageRes.ExpiredCount;
                skippedTotal += pageRes.SkippedAlreadyOpenCount;
                maxRowsCap = pageRes.MaxRowsCap;
                raisedProposalIDs.push(...pageRes.RaisedProposalIDs);
                raisedApprovalRequestIDs.push(...pageRes.RaisedApprovalRequestIDs);
                hasMore = pageRes.HasMore;
                if (!pageRes.HasMore) {
                    break;
                }
                const nextStart = pageRes.NextStartRow ?? startRow + pageRes.MaxRowsCap;
                if (nextStart <= startRow) {
                    stoppedOnNoAdvance = true;
                    errors.push({
                        GraphID: gid,
                        ErrorMessage: `Provisional expiry paging stopped: StartRow did not advance past ${startRow} while HasMore remained true.`,
                    });
                    break;
                }
                startRow = nextStart;
            }
            if (hasMore && !stoppedOnNoAdvance) {
                errors.push({
                    GraphID: gid,
                    ErrorMessage: `Provisional expiry reached maximum page cap (${maxExpiryPagesPerGraph}) while more due items remained (Finding 783/833).`,
                });
            }
            results.push({
                GraphID: gid,
                CheckedCount: checkedTotal,
                ExpiredCount: expiredTotal,
                RaisedProposalIDs: raisedProposalIDs,
                RaisedApprovalRequestIDs: raisedApprovalRequestIDs,
                SkippedAlreadyOpenCount: skippedTotal,
                HasMore: hasMore,
                MaxRowsCap: maxRowsCap,
            });
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`RunCanonProposalReviewBatch: ProcessExpiredProvisionalProposals failed on graph '${gid}': ${msg}`);
            errors.push({ GraphID: gid, ErrorMessage: msg });
        }
    }
    return { Results: results, Errors: errors };
}

/**
 * Finding 755 & 836: reloads stored proposal state under lock/transaction, increments `AIReviewAttemptCount`,
 * sets `AIReviewState` (`'Retrying'` or `'Failed'`) and `AIReviewLastError` (redacted for blind samples),
 * and verifies `Save()`.
 */
async function recordFailedReviewAttemptOnProposal(
    proposalId: string,
    fallbackPriorAttempts: number,
    maxAttempts: number,
    errorMessage: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    isBlindFailure = false,
): Promise<{ readonly AttemptCount: number; readonly CapReached: boolean; readonly SaveError?: string }> {
    let nextAttempt = fallbackPriorAttempts + 1;
    let capReached = nextAttempt >= maxAttempts;

    const persistAttempt = async (): Promise<void> => {
        if (typeof (provider as { ExecuteSQL?: unknown }).ExecuteSQL === 'function') {
            const locked = await LockAndReadProposalRowInTx(proposalId, contextUser, provider, 'AI review attempt');
            if (locked.Status !== 'Awaiting Approval' || locked.AIReviewedAt != null) {
                return;
            }
            nextAttempt = Math.max(0, Math.floor(Number(locked.AIReviewAttemptCount ?? 0))) + 1;
            capReached = nextAttempt >= maxAttempts;
        }
        const fresh = await provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, contextUser);
        if (!(await fresh.InnerLoad(CompositeKey.FromID(proposalId)))) { // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
            throw new Error(`Could not reload proposal '${proposalId}' to record failed AI review attempt.`);
        }
        if (fresh.Status !== 'Awaiting Approval' || fresh.AIReviewedAt != null) {
            return;
        }
        if (typeof (provider as { ExecuteSQL?: unknown }).ExecuteSQL !== 'function') {
            nextAttempt = Math.max(fallbackPriorAttempts, Math.floor(Number(fresh.AIReviewAttemptCount ?? 0))) + 1;
            capReached = nextAttempt >= maxAttempts;
        }
        fresh.AIReviewAttemptCount = nextAttempt;
        fresh.AIReviewState = capReached ? 'Failed' : 'Retrying';
        fresh.AIReviewLastError = isBlindFailure
            ? BLIND_SAMPLE_REVIEW_FAILURE_MESSAGE
            : errorMessage.slice(0, 1000);
        const saved = await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_AI_REVIEW_STAMP_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [PROPOSAL_LEDGER_ENTITY],
                userId: contextUser.ID,
                targetRecordId: fresh.ID,
            },
            () => fresh.Save(),
        );
        if (!saved) {
            throw new Error(fresh.LatestResult?.CompleteMessage ?? 'proposal.Save() returned false');
        }
    };

    try {
        const txProvider = toTransactableProvider(provider);
        if (txProvider) {
            await RunWithInMemoryProposalLock(
                proposalId,
                provider,
                `Proposal '${proposalId}' is locked while recording AI review attempt failure.`,
                () => RunInEntityTransaction(txProvider, persistAttempt),
            );
        } else {
            await RunWithInMemoryProposalLock(
                proposalId,
                provider,
                `Proposal '${proposalId}' is locked while recording AI review attempt failure.`,
                persistAttempt,
            );
        }
        return { AttemptCount: nextAttempt, CapReached: capReached };
    } catch (saveErr: unknown) {
        const saveMsg = saveErr instanceof Error ? saveErr.message : String(saveErr);
        LogError(
            `RunCanonProposalReviewBatch: failed persisting attempt state (${nextAttempt}/${maxAttempts}) on proposal '${proposalId}': ${saveMsg}`,
        );
        return { AttemptCount: nextAttempt, CapReached: capReached, SaveError: saveMsg };
    }
}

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
): Promise<{
    readonly Proposals: MJAIAgentLearningCycleProposalEntity[];
    readonly SkippedItems: CanonProposalReviewBatchSkippedItem[];
    readonly PendingRemainingCount: number;
}> {
    if (singleProposalId?.trim()) {
        const trimmedId = singleProposalId.trim();
        const entity = await provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, contextUser);
        if (!(await entity.InnerLoad(CompositeKey.FromID(trimmedId)))) { // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
            throw new Error(`RunCanonProposalReviewBatch: proposal '${trimmedId}' not found or unreadable.`);
        }
        const ownGraphId = extractAuthoritativeProposalGraphId(entity, graphsEntityId);
        if (!ownGraphId) {
            throw new Error(
                `RunCanonProposalReviewBatch: proposal '${entity.ID}' has no authoritative MJ: Graphs scope (PrimaryScopeEntityID/PrimaryScopeRecordID); refusing review (Finding 729).`,
            );
        }
        if (!allowedGraphSet.Has(ownGraphId)) {
            throw new Error(
                `RunCanonProposalReviewBatch: proposal '${entity.ID}' belongs to graph '${ownGraphId}', which is outside the caller's authorized GraphIDs scope (Finding 729).`,
            );
        }
        const canUseOwn = await GraphEngine.Instance.CanUserUseGraph(contextUser, ownGraphId, provider);
        if (!canUseOwn) {
            throw new Error(
                `RunCanonProposalReviewBatch: user '${contextUser.Name || contextUser.ID}' lacks Use permission on proposal graph '${ownGraphId}' (Finding 729).`,
            );
        }
        if (entity.AIReviewedAt != null) {
            throw new Error(
                `RunCanonProposalReviewBatch: proposal '${entity.ID}' was already AI-reviewed at ${String(entity.AIReviewedAt)}; re-reviewing is refused (Finding 728).`,
            );
        }
        if (entity.Status !== 'Awaiting Approval') {
            throw new Error(
                `RunCanonProposalReviewBatch: proposal '${entity.ID}' has status '${entity.Status}' (only 'Awaiting Approval' proposals may be reviewed).`,
            );
        }
        const priorAttempts = Math.max(0, Math.floor(Number(entity.AIReviewAttemptCount ?? 0)));
        if (entity.AIReviewState === 'Failed' || priorAttempts >= caps.MaxReviewAttempts) {
            throw new Error(
                `RunCanonProposalReviewBatch: proposal '${entity.ID}' has reached the maximum review attempt cap (${priorAttempts}/${caps.MaxReviewAttempts}) and is marked Failed (Finding 755).`,
            );
        }
        return { Proposals: [entity], SkippedItems: [], PendingRemainingCount: 0 };
    }

    const rv = RunView.FromMetadataProvider(provider);
    const scopeClause = graphsEntityId ? `[PrimaryScopeEntityID] = '${EscapeSQLString(graphsEntityId)}' AND ` : '';
    const graphList = graphIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
    // Findings 730 & 755: scan ALL open unreviewed proposals (with or without ProposingModelID) while
    // excluding Failed and attempt-capped rows directly in SQL using dedicated columns.
    const filter =
        `${scopeClause}[PrimaryScopeRecordID] IN (${graphList}) ` +
        `AND [Status] = 'Awaiting Approval' AND [AIReviewedAt] IS NULL ` +
        `AND ([AIReviewState] IS NULL OR [AIReviewState] IN ('Pending', 'Retrying')) ` +
        `AND [AIReviewAttemptCount] < ${caps.MaxReviewAttempts}`;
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
                    OrderBy: '__mj_CreatedAt ASC',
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
    const totalPending = typeof res.TotalRowCount === 'number' && res.TotalRowCount >= rows.length ? res.TotalRowCount : rows.length;
    return { Proposals: rows, SkippedItems: [], PendingRemainingCount: Math.max(0, totalPending - rows.length) };
}

async function computeReadOnlyAutonomySuggestions(
    graphIds: readonly string[],
    maxHistoryRows: number,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{ readonly Suggestions: DecisionClassAutonomySuggestion[]; readonly Truncated: boolean }> {
    const rv = RunView.FromMetadataProvider(provider);
    const graphList = graphIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
    const graphsEntityId = provider.EntityByName?.(GRAPHS_ENTITY)?.ID ?? null;
    const scopeClause = graphsEntityId ? `[PrimaryScopeEntityID] = '${EscapeSQLString(graphsEntityId)}' AND ` : '';
    const hasDecisionClassEntity = Boolean(provider.EntityByName?.(GRAPH_DECISION_CLASSES_ENTITY));

    const [classRes, propRes] = await ServerOperationScopeManager.Instance.RunWithAuthority(
        {
            operationKey: GRAPH_PROPOSAL_AI_REVIEW_STAMP_OPERATION,
            source: 'ServerEngine',
            allowedEntities: [PROPOSAL_LEDGER_ENTITY, GRAPH_DECISION_CLASSES_ENTITY],
            userId: contextUser.ID,
        },
        async () => {
            const views = [
                ...(hasDecisionClassEntity
                    ? [
                          {
                              EntityName: GRAPH_DECISION_CLASSES_ENTITY,
                              Fields: ['GraphID', 'DecisionClass', 'Mode'],
                              ExtraFilter: `[GraphID] IN (${graphList})`,
                              MaxRows: maxHistoryRows + 1,
                              ResultType: 'simple' as const,
                              BypassCache: true,
                          },
                      ]
                    : []),
                {
                    EntityName: PROPOSAL_LEDGER_ENTITY,
                    Fields: [
                        'ID',
                        'PrimaryScopeRecordID',
                        'ProposalType',
                        'AppliedGraphConceptID',
                        'AIReviewerDecision',
                        'Status',
                        'ApprovalRequestID',
                        'PromotionRoute',
                        'ReviewBrief',
                    ],
                    ExtraFilter:
                        `${scopeClause}[PrimaryScopeRecordID] IN (${graphList}) ` +
                        `AND [AIReviewerDecision] IS NOT NULL AND [Status] IN ('Approved', 'Applied', 'Rejected')`,
                    OrderBy: '__mj_UpdatedAt DESC',
                    MaxRows: maxHistoryRows + 1,
                    ResultType: 'simple' as const,
                    BypassCache: true,
                },
            ];
            const results = await rv.RunViews(views, contextUser);
            return hasDecisionClassEntity
                ? [results[0], results[1]]
                : [{ Success: true, Results: [], TotalRowCount: 0, ErrorMessage: '' }, results[0]];
        },
    );

    if (!classRes.Success) {
        throw new Error(`RunCanonProposalReviewBatch failed loading decision classes: ${classRes.ErrorMessage ?? 'unknown error'}`);
    }
    if (!propRes.Success) {
        throw new Error(`RunCanonProposalReviewBatch failed loading settled proposals for autonomy advisor: ${propRes.ErrorMessage ?? 'unknown error'}`);
    }

    const rawClasses = (classRes.Results ?? []) as Pick<MJGraphDecisionClassEntity, 'GraphID' | 'DecisionClass' | 'Mode'>[];
    const rawProposals = (propRes.Results ?? []) as Pick<
        MJAIAgentLearningCycleProposalEntity,
        | 'ID'
        | 'PrimaryScopeRecordID'
        | 'ProposalType'
        | 'AppliedGraphConceptID'
        | 'AIReviewerDecision'
        | 'Status'
        | 'ApprovalRequestID'
        | 'PromotionRoute'
        | 'ReviewBrief'
    >[];
    const truncated = rawClasses.length > maxHistoryRows || rawProposals.length > maxHistoryRows;
    const classes = rawClasses.slice(0, maxHistoryRows);
    const settledProposals = rawProposals.slice(0, maxHistoryRows);

    const requestIds = Array.from(new UUIDSet(settledProposals.map((p) => p.ApprovalRequestID).filter((id): id is string => Boolean(id))));
    // Findings 753 & 787: chunked human-settlement lookup that throws on error and excludes the MJ system user.
    const humanRequestIds = await LoadHumanSettledRequestIds(requestIds, contextUser, provider);

    const conceptIds = Array.from(new UUIDSet(settledProposals.map((p) => p.AppliedGraphConceptID).filter((id): id is string => Boolean(id))));
    const conceptTypeById = await LoadConceptTypesById(conceptIds, contextUser, provider);

    // Finding 753: single canonical EvaluateHumanAIAgreement; track all observed classes so classes
    // with 0 blind decisions explicitly surface "Not enough data" rather than silently vanishing.
    const countsByKey = new Map<string, { graphId: string; decisionClass: string; decisions: number; agreements: number }>();
    for (const p of settledProposals) {
        if (!p.PrimaryScopeRecordID) continue;
        const evalResult = EvaluateHumanAIAgreement(p, { HumanSettledRequestIds: humanRequestIds });
        if (!evalResult.IsHumanSettled || evalResult.AgreedWithAI === null) continue;
        const conceptType = p.AppliedGraphConceptID ? (conceptTypeById.Get(p.AppliedGraphConceptID) ?? null) : null;
        const classDisplay = FormatDecisionClassKey(p.ProposalType, conceptType);
        const bucketKey = `${p.PrimaryScopeRecordID.toLowerCase()}::${classDisplay.toLowerCase()}`;
        const cur = countsByKey.get(bucketKey) ?? { graphId: p.PrimaryScopeRecordID, decisionClass: classDisplay, decisions: 0, agreements: 0 };
        if (evalResult.IsBlindSample) {
            cur.decisions++;
            if (evalResult.AgreedWithAI) cur.agreements++;
        }
        countsByKey.set(bucketKey, cur);
    }

    const records: DecisionClassAgreementRecord[] = [];
    const seenBucketKeys = new Set<string>();
    for (const c of classes) {
        const key = `${c.GraphID.toLowerCase()}::${c.DecisionClass.trim().toLowerCase()}`;
        seenBucketKeys.add(key);
        const stats = countsByKey.get(key) ?? { decisions: 0, agreements: 0 };
        records.push({
            GraphID: c.GraphID,
            DecisionClass: c.DecisionClass,
            CurrentMode: c.Mode,
            DecisionCount: stats.decisions,
            AgreementCount: stats.agreements,
        });
    }
    for (const [key, stats] of countsByKey.entries()) {
        if (seenBucketKeys.has(key)) continue;
        records.push({
            GraphID: stats.graphId,
            DecisionClass: stats.decisionClass,
            CurrentMode: 'Review',
            DecisionCount: stats.decisions,
            AgreementCount: stats.agreements,
        });
    }

    if (records.length === 0) return { Suggestions: [], Truncated: truncated };
    const suggestions = await ComputeDecisionClassAutonomySuggestionsFromSettings(records, contextUser, provider);
    return { Suggestions: suggestions, Truncated: truncated };
}
