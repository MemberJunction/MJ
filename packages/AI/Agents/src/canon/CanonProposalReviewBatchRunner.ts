/**
 * @fileoverview Production Canon Proposal AI Review Batch Runner (Wave 5 Slice 5.2 / Findings
 * 594–596, 609, 633, 728–735, 739, 741, 747, 749 & 750).
 *
 * @module @memberjunction/ai-agents
 */

import {
    CompositeKey,
    LogError,
    Metadata,
    RunView,
    ServerOperationScopeManager,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import {
    AGENT_REQUESTS_ENTITY,
    ClassifyReviewBriefBlindSample,
    ComputeDecisionClassAutonomySuggestionsFromSettings,
    DidAIReviewerAgreeWithDecision,
    FormatDecisionClassKey,
    GRAPH_PROPOSAL_AI_REVIEW_STAMP_OPERATION,
    GraphEngine,
    MapProposalStatusToHumanDecision,
    ProcessExpiredProvisionalProposals,
    PROPOSAL_LEDGER_ENTITY,
    RunWithInMemoryProposalLock,
    type DecisionClassAgreementRecord,
    type DecisionClassAutonomySuggestion,
    type ExpiredProvisionalProcessingResult,
    type MJAIAgentLearningCycleProposalEntity,
    type MJAIAgentRequestEntity,
    type MJGraphConceptEntity,
    type MJGraphDecisionClassEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, SafeJSONParse, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    GetConfiguredCanonReviewerModelIDs,
    ResolveIndependentReviewerModelID,
    ReviewCanonProposalWithAI,
    type ICanonAIReviewerModel,
    type ReviewCanonProposalWithAIResult,
} from './CanonProposalAIReviewer';
import {
    LoadProposalDependentsForReview,
    LoadProposalEvidenceLinksForReview,
    ReadCanonReviewBatchCaps,
    type CanonProposalReviewBatchCaps,
} from './CanonProposalReviewBatchHelpers';

const GRAPHS_ENTITY = 'MJ: Graphs';
const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const GRAPH_DECISION_CLASSES_ENTITY = 'MJ: Graph Decision Classes';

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
    readonly CapsApplied: CanonProposalReviewBatchCaps;
    readonly AutonomyHistoryTruncated: boolean;
    readonly Items: readonly CanonProposalReviewBatchItemOutcome[];
    readonly SkippedItems: readonly CanonProposalReviewBatchSkippedItem[];
    readonly ExpiredProvisionalResults: readonly ExpiredProvisionalProcessingResult[];
    readonly ExpiryErrors: readonly CanonProposalReviewExpiryError[];
    readonly AutonomySuggestions: readonly DecisionClassAutonomySuggestion[];
}

interface ReviewAttemptStateEnvelope {
    readonly ReviewState?: 'Retrying' | 'Failed';
    readonly ReviewAttemptCount?: number;
    readonly MaxReviewAttempts?: number;
    readonly LastReviewError?: string;
    readonly LastReviewAttemptAt?: string;
    readonly IsRecommendationHidden?: boolean;
}

function parseReviewAttemptState(reviewBrief: string | null | undefined): {
    readonly State: 'Retrying' | 'Failed' | null;
    readonly AttemptCount: number;
} {
    if (!reviewBrief || typeof reviewBrief !== 'string') {
        return { State: null, AttemptCount: 0 };
    }
    const parsed = SafeJSONParse<ReviewAttemptStateEnvelope>(reviewBrief);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { State: null, AttemptCount: 0 };
    }
    const count =
        typeof parsed.ReviewAttemptCount === 'number' && Number.isFinite(parsed.ReviewAttemptCount) && parsed.ReviewAttemptCount >= 0
            ? Math.floor(parsed.ReviewAttemptCount)
            : 0;
    const state = parsed.ReviewState === 'Failed' || parsed.ReviewState === 'Retrying' ? parsed.ReviewState : null;
    return { State: state, AttemptCount: count };
}

function resolveBatchProvider(params: RunCanonProposalReviewBatchParams): IMetadataProvider {
    const provider = params.Provider ?? params.ContextUser?.OwningProvider ?? Metadata.Provider;
    if (!provider) {
        throw new Error('RunCanonProposalReviewBatch: no metadata provider available (pass params.Provider).');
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
 * Production orchestrator for Canon Wave 5 Slices 5.2 & 5.3 (Findings 594–596, 609, 633, 728–735, 739, 747, 749, 750).
 */
export async function RunCanonProposalReviewBatch(
    params: RunCanonProposalReviewBatchParams,
): Promise<RunCanonProposalReviewBatchResult> {
    const provider = resolveBatchProvider(params);
    const contextUser = params.ContextUser;
    const uniqueGraphIds = Array.from(new UUIDSet(params.GraphIDs.filter((id) => id.trim().length > 0)));
    const caps = await ReadCanonReviewBatchCaps(params.MaxProposals, contextUser, provider);

    if (uniqueGraphIds.length === 0) {
        return {
            ReviewedCount: 0,
            AutoPromotedCount: 0,
            FailedCount: 0,
            SkippedCount: 0,
            AttemptCapReachedCount: 0,
            PendingRemainingCount: 0,
            CapsApplied: caps,
            AutonomyHistoryTruncated: false,
            Items: [],
            SkippedItems: [],
            ExpiredProvisionalResults: [],
            ExpiryErrors: [],
            AutonomySuggestions: [],
        };
    }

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

    const runAIReview = params.RunAIReview !== false;
    const runProvisionalExpiry = params.RunProvisionalExpiry !== false;
    const autoPromote = params.AutoPromote !== false;
    const now = params.Now ?? new Date();
    const graphsEntityId = provider.EntityByName?.(GRAPHS_ENTITY)?.ID ?? null;
    const allowedGraphSet = new UUIDSet(uniqueGraphIds);

    const items: CanonProposalReviewBatchItemOutcome[] = [];
    const skippedItems: CanonProposalReviewBatchSkippedItem[] = [];
    let reviewedCount = 0;
    let autoPromotedCount = 0;
    let failedCount = 0;
    let attemptCapReachedCount = 0;
    let pendingRemainingCount = 0;

    if (runAIReview) {
        const loaded = await loadPendingProposalsForReview(
            uniqueGraphIds,
            allowedGraphSet,
            graphsEntityId,
            params.ProposalID ?? null,
            caps,
            contextUser,
            provider,
        );
        pendingRemainingCount = loaded.PendingRemainingCount;
        skippedItems.push(...loaded.SkippedItems);

        for (const proposal of loaded.Proposals) {
            const graphId = extractAuthoritativeProposalGraphId(proposal, graphsEntityId);
            if (!graphId || !allowedGraphSet.Has(graphId)) {
                skippedItems.push({
                    ProposalID: proposal.ID,
                    GraphID: graphId,
                    Reason: 'Proposal has no valid target graph within the authorized GraphIDs scope (Finding 729).',
                });
                continue;
            }
            const priorAttempt = parseReviewAttemptState(proposal.ReviewBrief);
            if (priorAttempt.State === 'Failed' || priorAttempt.AttemptCount >= caps.MaxReviewAttempts) {
                skippedItems.push({
                    ProposalID: proposal.ID,
                    GraphID: graphId,
                    Reason: `Review attempt cap reached (${priorAttempt.AttemptCount}/${caps.MaxReviewAttempts}); marked Failed (Finding 731).`,
                });
                continue;
            }
            try {
                const reviewerModelId =
                    explicitReviewerModelId ||
                    (await ResolveIndependentReviewerModelID(proposal.ProposingModelID, contextUser));
                const [evidenceResult, dependentsResult] = await Promise.all([
                    LoadProposalEvidenceLinksForReview(proposal.ID, caps.MaxEvidenceLinks, contextUser, provider),
                    LoadProposalDependentsForReview(proposal, caps.MaxDependents, contextUser, provider),
                ]);
                const result: ReviewCanonProposalWithAIResult = await ReviewCanonProposalWithAI({
                    Proposal: proposal,
                    GraphID: graphId,
                    ReviewerModelID: reviewerModelId,
                    TargetSummary: `${proposal.ProposalType}: ${proposal.Title}`,
                    EvidenceLinks: evidenceResult.Links,
                    EvidenceLinksTruncated: evidenceResult.Truncated,
                    TotalEvidenceLinksCount: evidenceResult.TotalCount,
                    Dependents: dependentsResult.Dependents,
                    DependentsTruncated: dependentsResult.Truncated,
                    TotalDependentsCount: dependentsResult.TotalCount,
                    ReviewerModel: params.ReviewerModel,
                    ReviewedAt: now,
                    AutoPromoteAfterReview: autoPromote,
                    ContextUser: contextUser,
                    Provider: provider,
                });
                reviewedCount++;
                const promoted = result.AutoPromotionResult?.Promoted === true;
                if (promoted) autoPromotedCount++;
                items.push({
                    ProposalID: proposal.ID,
                    GraphID: graphId,
                    Success: true,
                    Decision: result.Proposal.AIReviewerDecision,
                    AutoPromoted: promoted,
                    TargetStatus: result.AutoPromotionResult?.TargetStatus ?? null,
                    AttemptCount: priorAttempt.AttemptCount + 1,
                    AttemptCapReached: false,
                });
            } catch (err: unknown) {
                const msg = err instanceof Error ? err.message : String(err);
                LogError(`RunCanonProposalReviewBatch: failed reviewing proposal '${proposal.ID}': ${msg}`);
                const nextAttempt = priorAttempt.AttemptCount + 1;
                const capReached = nextAttempt >= caps.MaxReviewAttempts;
                await recordFailedReviewAttemptOnProposal(proposal, nextAttempt, caps.MaxReviewAttempts, msg, now, contextUser, provider);
                failedCount++;
                if (capReached) attemptCapReachedCount++;
                items.push({
                    ProposalID: proposal.ID,
                    GraphID: graphId,
                    Success: false,
                    Decision: null,
                    AutoPromoted: false,
                    TargetStatus: null,
                    AttemptCount: nextAttempt,
                    AttemptCapReached: capReached,
                    ErrorMessage: msg,
                });
            }
        }
    }

    const expiredResults: ExpiredProvisionalProcessingResult[] = [];
    const expiryErrors: CanonProposalReviewExpiryError[] = [];
    if (runProvisionalExpiry) {
        for (const gid of uniqueGraphIds) {
            try {
                expiredResults.push(
                    await ProcessExpiredProvisionalProposals(gid, contextUser, provider, { Now: now }),
                );
            } catch (err: unknown) {
                const msg = err instanceof Error ? err.message : String(err);
                LogError(`RunCanonProposalReviewBatch: ProcessExpiredProvisionalProposals failed on graph '${gid}': ${msg}`);
                expiryErrors.push({ GraphID: gid, ErrorMessage: msg });
            }
        }
    }

    const autonomy = await computeReadOnlyAutonomySuggestions(
        uniqueGraphIds,
        caps.MaxAutonomyHistoryRows,
        contextUser,
        provider,
    );

    return {
        ReviewedCount: reviewedCount,
        AutoPromotedCount: autoPromotedCount,
        FailedCount: failedCount,
        SkippedCount: skippedItems.length,
        AttemptCapReachedCount: attemptCapReachedCount,
        PendingRemainingCount: pendingRemainingCount,
        CapsApplied: caps,
        AutonomyHistoryTruncated: autonomy.Truncated,
        Items: items,
        SkippedItems: skippedItems,
        ExpiredProvisionalResults: expiredResults,
        ExpiryErrors: expiryErrors,
        AutonomySuggestions: autonomy.Suggestions,
    };
}

async function recordFailedReviewAttemptOnProposal(
    proposal: MJAIAgentLearningCycleProposalEntity,
    attemptCount: number,
    maxAttempts: number,
    errorMessage: string,
    now: Date,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<void> {
    if (proposal.Status !== 'Awaiting Approval' || proposal.AIReviewedAt != null) return;
    const envelope: ReviewAttemptStateEnvelope = {
        ReviewState: attemptCount >= maxAttempts ? 'Failed' : 'Retrying',
        ReviewAttemptCount: attemptCount,
        MaxReviewAttempts: maxAttempts,
        LastReviewError: errorMessage.slice(0, 1000),
        LastReviewAttemptAt: now.toISOString(),
        IsRecommendationHidden: false,
    };
    try {
        await RunWithInMemoryProposalLock(
            proposal.ID,
            provider,
            `Proposal '${proposal.ID}' is locked while recording AI review attempt failure.`,
            async () => {
                proposal.ReviewBrief = JSON.stringify(envelope);
                await ServerOperationScopeManager.Instance.RunWithAuthority(
                    {
                        operationKey: GRAPH_PROPOSAL_AI_REVIEW_STAMP_OPERATION,
                        source: 'ServerEngine',
                        allowedEntities: [PROPOSAL_LEDGER_ENTITY],
                        userId: proposal.ContextCurrentUser?.ID ?? contextUser.ID,
                        targetRecordId: proposal.ID,
                    },
                    () => proposal.Save(),
                );
            },
        );
    } catch (saveErr: unknown) {
        LogError(
            `RunCanonProposalReviewBatch: failed persisting attempt state (${attemptCount}/${maxAttempts}) on proposal '${proposal.ID}': ${saveErr instanceof Error ? saveErr.message : String(saveErr)}`,
        );
    }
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
        const priorAttempt = parseReviewAttemptState(entity.ReviewBrief);
        if (priorAttempt.State === 'Failed' || priorAttempt.AttemptCount >= caps.MaxReviewAttempts) {
            throw new Error(
                `RunCanonProposalReviewBatch: proposal '${entity.ID}' has reached the maximum review attempt cap (${priorAttempt.AttemptCount}/${caps.MaxReviewAttempts}) and is marked Failed (Finding 731).`,
            );
        }
        return { Proposals: [entity], SkippedItems: [], PendingRemainingCount: 0 };
    }

    const rv = RunView.FromMetadataProvider(provider);
    const scopeClause = graphsEntityId ? `[PrimaryScopeEntityID] = '${EscapeSQLString(graphsEntityId)}' AND ` : '';
    const graphList = graphIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
    const filter =
        `${scopeClause}[PrimaryScopeRecordID] IN (${graphList}) ` +
        `AND [Status] = 'Awaiting Approval' AND [AIReviewedAt] IS NULL ` +
        `AND ([ReviewBrief] IS NULL OR [ReviewBrief] NOT LIKE '%"ReviewState":"Failed"%')`;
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
            allowedEntities: [PROPOSAL_LEDGER_ENTITY],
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
                              OrderBy: 'DecisionClass ASC',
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
                        'ReviewBrief',
                    ],
                    ExtraFilter: `${scopeClause}[PrimaryScopeRecordID] IN (${graphList}) AND [AIReviewerDecision] IS NOT NULL AND [Status] IN ('Applied', 'Rejected')`,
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
        'ID' | 'PrimaryScopeRecordID' | 'ProposalType' | 'AppliedGraphConceptID' | 'AIReviewerDecision' | 'Status' | 'ApprovalRequestID' | 'ReviewBrief'
    >[];
    const truncated = rawClasses.length > maxHistoryRows || rawProposals.length > maxHistoryRows;
    const classes = rawClasses.slice(0, maxHistoryRows);
    const settledProposals = rawProposals.slice(0, maxHistoryRows);

    // Finding 739: count ONLY human-settled (`ResponseByUserID IS NOT NULL`) AND D41 blind-sampled rows.
    const blindSettled = settledProposals.filter(
        (p) => p.ApprovalRequestID && p.PrimaryScopeRecordID && p.AIReviewerDecision && ClassifyReviewBriefBlindSample(p.ReviewBrief) === 'blind',
    );
    const requestIds = Array.from(new UUIDSet(blindSettled.map((p) => p.ApprovalRequestID!).filter(Boolean)));
    const humanRequestIds = new UUIDSet();
    if (requestIds.length > 0) {
        const reqRes = await rv.RunView<Pick<MJAIAgentRequestEntity, 'ID' | 'ResponseByUserID'>>(
            {
                EntityName: AGENT_REQUESTS_ENTITY,
                Fields: ['ID', 'ResponseByUserID'],
                ExtraFilter: `[ID] IN (${requestIds.map((id) => `'${EscapeSQLString(id)}'`).join(',')}) AND [ResponseByUserID] IS NOT NULL`,
                MaxRows: requestIds.length,
                ResultType: 'simple',
                BypassCache: true,
            },
            contextUser,
        );
        if (!reqRes.Success) {
            throw new Error(`RunCanonProposalReviewBatch failed loading human settlement flags: ${reqRes.ErrorMessage ?? 'unknown error'}`);
        }
        for (const r of reqRes.Results ?? []) {
            if (r.ID && r.ResponseByUserID) humanRequestIds.Add(r.ID);
        }
    }

    const conceptIds = Array.from(new UUIDSet(blindSettled.map((p) => p.AppliedGraphConceptID).filter((id): id is string => Boolean(id))));
    const conceptTypeById = new UUIDMap<string>();
    if (conceptIds.length > 0) {
        const cRes = await rv.RunView<Pick<MJGraphConceptEntity, 'ID' | 'ConceptType'>>(
            {
                EntityName: GRAPH_CONCEPTS_ENTITY,
                Fields: ['ID', 'ConceptType'],
                ExtraFilter: `[ID] IN (${conceptIds.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
                MaxRows: conceptIds.length,
                ResultType: 'simple',
                BypassCache: true,
            },
            contextUser,
        );
        if (!cRes.Success) {
            throw new Error(`RunCanonProposalReviewBatch failed loading concept types for autonomy advisor: ${cRes.ErrorMessage ?? 'unknown error'}`);
        }
        for (const c of cRes.Results ?? []) {
            if (c.ID && c.ConceptType) conceptTypeById.Set(c.ID, c.ConceptType);
        }
    }

    const countsByKey = new Map<string, { graphId: string; decisionClass: string; decisions: number; agreements: number }>();
    for (const p of blindSettled) {
        if (!p.ApprovalRequestID || !humanRequestIds.Has(p.ApprovalRequestID) || !p.PrimaryScopeRecordID || !p.AIReviewerDecision) continue;
        const outcome = MapProposalStatusToHumanDecision(p.Status);
        if (!outcome) continue;
        const conceptType = p.AppliedGraphConceptID ? (conceptTypeById.Get(p.AppliedGraphConceptID) ?? null) : null;
        const classDisplay = FormatDecisionClassKey(p.ProposalType, conceptType);
        const bucketKey = `${p.PrimaryScopeRecordID.toLowerCase()}::${classDisplay.toLowerCase()}`;
        const cur = countsByKey.get(bucketKey) ?? { graphId: p.PrimaryScopeRecordID, decisionClass: classDisplay, decisions: 0, agreements: 0 };
        cur.decisions++;
        if (DidAIReviewerAgreeWithDecision(p.AIReviewerDecision, outcome)) cur.agreements++;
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
