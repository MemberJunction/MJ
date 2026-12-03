/**
 * @fileoverview Production Canon Proposal AI Review Batch Runner (Wave 5 Slice 5.2 / Findings 633 & 609).
 *
 * Connects the Slice 5.2 independent AI Reviewer (`ReviewCanonProposalWithAI`), Slice 5.3 governed
 * automatic promotion (`ApplyAutomaticProposalPromotion`), D28 expired-Provisional ratification
 * (`ProcessExpiredProvisionalProposals`), and D41 read-only autonomy suggestion advisor
 * (`ComputeDecisionClassAutonomySuggestionsFromSettings`) into one server-side execution path
 * invoked by the `Review Canon Proposals` action and its shipped scheduled job.
 *
 * @module @memberjunction/ai-agents
 */

import { CompositeKey, LogError, Metadata, RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
    AGENT_REQUESTS_ENTITY,
    ComputeDecisionClassAutonomySuggestionsFromSettings,
    FormatDecisionClassKey,
    GraphEngine,
    ProcessExpiredProvisionalProposals,
    PROPOSAL_LEDGER_ENTITY,
    PROPOSAL_SOURCE_ENTITY,
    type DecisionClassAgreementRecord,
    type DecisionClassAutonomySuggestion,
    type ExpiredProvisionalProcessingResult,
    type MJAIAgentLearningCycleProposalEntity,
    type MJAIAgentLearningCycleProposalSourceEntity,
    type MJAIAgentRequestEntity,
    type MJGraphConceptEntity,
    type MJGraphDecisionClassEntity,
    type MJGraphEdgeEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, IndexByUUID, UUIDMap, UUIDSet } from '@memberjunction/global';
import {
    ResolveIndependentReviewerModelID,
    ReviewCanonProposalWithAI,
    type ICanonAIReviewerModel,
    type ReviewCanonProposalWithAIResult,
} from './CanonProposalAIReviewer';
import type { CanonReviewBriefDependent, CanonReviewBriefEvidenceLink } from './CanonReviewBriefBuilder';

const GRAPHS_ENTITY = 'MJ: Graphs';
const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const GRAPH_EDGES_ENTITY = 'MJ: Graph Edges';
const GRAPH_DECISION_CLASSES_ENTITY = 'MJ: Graph Decision Classes';
const DEFAULT_MAX_PROPOSALS_PER_BATCH = 20; // Bounds LLM AI-review calls per scheduled batch invocation
const MAX_PROPOSALS_PER_BATCH_LIMIT = 100; // Hard ceiling on proposals reviewed in a single batch run

/** Input parameters for {@link RunCanonProposalReviewBatch}. */
export interface RunCanonProposalReviewBatchParams {
    /** Graph IDs to process (caller must hold `Use` permission on every graph, A36). */
    readonly GraphIDs: readonly string[];
    /** Optional single proposal ID to review instead of scanning unreviewed open proposals. */
    readonly ProposalID?: string | null;
    /** Max open unreviewed proposals to process (default 20, capped at 100). */
    readonly MaxProposals?: number;
    /** Whether to evaluate governed automatic promotion after an AI `Approve` decision (default `true`). */
    readonly AutoPromote?: boolean;
    /** Optional explicit reviewer model ID override (when omitted, resolved from `Canon Proposal Reviewer` config). */
    readonly ReviewerModelID?: string | null;
    /** Optional injectable AI reviewer model for deterministic testing. */
    readonly ReviewerModel?: ICanonAIReviewerModel;
    /** Optional clock override. */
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
    readonly ErrorMessage?: string;
}

/** Aggregate result returned by {@link RunCanonProposalReviewBatch}. */
export interface RunCanonProposalReviewBatchResult {
    readonly ReviewedCount: number;
    readonly AutoPromotedCount: number;
    readonly FailedCount: number;
    readonly Items: readonly CanonProposalReviewBatchItemOutcome[];
    readonly ExpiredProvisionalResults: readonly ExpiredProvisionalProcessingResult[];
    readonly AutonomySuggestions: readonly DecisionClassAutonomySuggestion[];
}

/**
 * Production orchestrator for Canon Wave 5 Slices 5.2 & 5.3 (Findings 594, 595, 596, 609, 633):
 * 1. Verifies `Use` permission on every target graph (A36).
 * 2. Loads unreviewed `Awaiting Approval` proposals with a stored `ProposingModelID`.
 * 3. Hydrates real evidence links & downstream dependents from DB rows and runs
 *    {@link ReviewCanonProposalWithAI} (with governed {@link ApplyAutomaticProposalPromotion}).
 * 4. Runs {@link ProcessExpiredProvisionalProposals} for expired D28 Provisional items.
 * 5. Computes read-only D41 autonomy upgrade suggestions via {@link ComputeDecisionClassAutonomySuggestionsFromSettings}.
 */
export async function RunCanonProposalReviewBatch(
    params: RunCanonProposalReviewBatchParams,
): Promise<RunCanonProposalReviewBatchResult> {
    const provider = params.Provider ?? Metadata.Provider;
    const contextUser = params.ContextUser;
    const uniqueGraphIds = Array.from(new UUIDSet(params.GraphIDs.filter((id) => id.trim().length > 0)));
    if (uniqueGraphIds.length === 0) {
        return {
            ReviewedCount: 0,
            AutoPromotedCount: 0,
            FailedCount: 0,
            Items: [],
            ExpiredProvisionalResults: [],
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

    const maxProposals = Math.max(
        1,
        Math.min(MAX_PROPOSALS_PER_BATCH_LIMIT, Math.floor(params.MaxProposals ?? DEFAULT_MAX_PROPOSALS_PER_BATCH)),
    );
    const proposals = await loadPendingProposalsForReview(uniqueGraphIds, params.ProposalID ?? null, maxProposals, contextUser, provider);
    const autoPromote = params.AutoPromote !== false;

    const items: CanonProposalReviewBatchItemOutcome[] = [];
    let reviewedCount = 0;
    let autoPromotedCount = 0;
    let failedCount = 0;

    for (const proposal of proposals) {
        const graphId = proposal.PrimaryScopeRecordID?.trim() || uniqueGraphIds[0];
        try {
            const reviewerModelId =
                params.ReviewerModelID?.trim() ||
                (await ResolveIndependentReviewerModelID(proposal.ProposingModelID, contextUser));
            const [evidenceLinks, dependents] = await Promise.all([
                loadProposalEvidenceLinks(proposal.ID, contextUser, provider),
                loadProposalDependents(proposal, contextUser, provider),
            ]);
            const result: ReviewCanonProposalWithAIResult = await ReviewCanonProposalWithAI({
                Proposal: proposal,
                GraphID: graphId,
                ReviewerModelID: reviewerModelId,
                TargetSummary: `${proposal.ProposalType}: ${proposal.Title}`,
                EvidenceLinks: evidenceLinks,
                Dependents: dependents,
                ReviewerModel: params.ReviewerModel,
                ReviewedAt: params.Now,
                AutoPromoteAfterReview: autoPromote,
                ContextUser: contextUser,
                Provider: provider,
            });
            reviewedCount++;
            const promoted = result.AutoPromotionResult?.Promoted === true;
            if (promoted) {
                autoPromotedCount++;
            }
            items.push({
                ProposalID: proposal.ID,
                GraphID: graphId,
                Success: true,
                Decision: result.Proposal.AIReviewerDecision,
                AutoPromoted: promoted,
                TargetStatus: result.AutoPromotionResult?.TargetStatus ?? null,
            });
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`RunCanonProposalReviewBatch: failed reviewing proposal '${proposal.ID}': ${msg}`);
            failedCount++;
            items.push({
                ProposalID: proposal.ID,
                GraphID: graphId,
                Success: false,
                Decision: null,
                AutoPromoted: false,
                TargetStatus: null,
                ErrorMessage: msg,
            });
        }
    }

    const expiredResults: ExpiredProvisionalProcessingResult[] = [];
    for (const gid of uniqueGraphIds) {
        try {
            expiredResults.push(
                await ProcessExpiredProvisionalProposals(gid, contextUser, provider, { Now: params.Now }),
            );
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`RunCanonProposalReviewBatch: ProcessExpiredProvisionalProposals failed on graph '${gid}': ${msg}`);
        }
    }

    const autonomySuggestions = await computeReadOnlyAutonomySuggestions(uniqueGraphIds, contextUser, provider);

    return {
        ReviewedCount: reviewedCount,
        AutoPromotedCount: autoPromotedCount,
        FailedCount: failedCount,
        Items: items,
        ExpiredProvisionalResults: expiredResults,
        AutonomySuggestions: autonomySuggestions,
    };
}

async function loadPendingProposalsForReview(
    graphIds: readonly string[],
    singleProposalId: string | null,
    maxProposals: number,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<MJAIAgentLearningCycleProposalEntity[]> {
    if (singleProposalId?.trim()) {
        const entity = await provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, contextUser);
        if (!(await entity.InnerLoad(CompositeKey.FromID(singleProposalId.trim())))) { // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
            return [];
        }
        return [entity];
    }
    const rv = RunView.FromMetadataProvider(provider);
    const graphsEntityId = provider.EntityByName?.(GRAPHS_ENTITY)?.ID ?? null;
    const scopeClause = graphsEntityId ? `[PrimaryScopeEntityID] = '${EscapeSQLString(graphsEntityId)}' AND ` : '';
    const graphList = graphIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
    const res = await rv.RunView<MJAIAgentLearningCycleProposalEntity>(
        {
            EntityName: PROPOSAL_LEDGER_ENTITY,
            ExtraFilter: `${scopeClause}[PrimaryScopeRecordID] IN (${graphList}) AND [Status] = 'Awaiting Approval' AND [AIReviewedAt] IS NULL AND [ProposingModelID] IS NOT NULL`,
            OrderBy: '__mj_CreatedAt ASC',
            MaxRows: maxProposals,
            ResultType: 'entity_object',
            BypassCache: true,
        },
        contextUser,
    );
    if (!res.Success) {
        throw new Error(`RunCanonProposalReviewBatch failed loading pending proposals: ${res.ErrorMessage ?? 'unknown error'}`);
    }
    return res.Results ?? [];
}

async function loadProposalEvidenceLinks(
    proposalId: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<CanonReviewBriefEvidenceLink[]> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<
        Pick<
            MJAIAgentLearningCycleProposalSourceEntity,
            | 'SourceEntityID'
            | 'SourceRecordID'
            | 'SourceGraphConceptID'
            | 'SourceGraphEdgeID'
            | 'SourceNoteID'
            | 'SourceAgentRunID'
            | 'SourceConversationDetailID'
            | 'TrustTierAtSnapshot'
            | 'Role'
        >
    >(
        {
            EntityName: PROPOSAL_SOURCE_ENTITY,
            Fields: [
                'SourceEntityID',
                'SourceRecordID',
                'SourceGraphConceptID',
                'SourceGraphEdgeID',
                'SourceNoteID',
                'SourceAgentRunID',
                'SourceConversationDetailID',
                'TrustTierAtSnapshot',
                'Role',
            ],
            ExtraFilter: `[ProposalID] = '${EscapeSQLString(proposalId)}'`,
            MaxRows: 50,
            ResultType: 'simple',
            BypassCache: true,
        },
        contextUser,
    );
    if (!res.Success || !res.Results) {
        return [];
    }
    const entitiesById = IndexByUUID(provider.Entities ?? []);
    return res.Results.map((s): CanonReviewBriefEvidenceLink => {
        if (s.SourceEntityID && s.SourceRecordID) {
            const entName = entitiesById.Get(s.SourceEntityID)?.Name ?? s.SourceEntityID;
            return { SourceEntityName: entName, SourceRecordID: s.SourceRecordID, Label: `${entName} (${s.Role})`, AuthorityTier: s.TrustTierAtSnapshot, Excerpt: null };
        }
        if (s.SourceGraphConceptID) {
            return { SourceEntityName: GRAPH_CONCEPTS_ENTITY, SourceRecordID: s.SourceGraphConceptID, Label: `Graph Concept (${s.Role})`, AuthorityTier: s.TrustTierAtSnapshot, Excerpt: null };
        }
        if (s.SourceGraphEdgeID) {
            return { SourceEntityName: GRAPH_EDGES_ENTITY, SourceRecordID: s.SourceGraphEdgeID, Label: `Graph Edge (${s.Role})`, AuthorityTier: s.TrustTierAtSnapshot, Excerpt: null };
        }
        if (s.SourceNoteID) {
            return { SourceEntityName: 'MJ: AI Agent Notes', SourceRecordID: s.SourceNoteID, Label: `Agent Note (${s.Role})`, AuthorityTier: s.TrustTierAtSnapshot, Excerpt: null };
        }
        if (s.SourceAgentRunID) {
            return { SourceEntityName: 'MJ: AI Agent Runs', SourceRecordID: s.SourceAgentRunID, Label: `Agent Run (${s.Role})`, AuthorityTier: s.TrustTierAtSnapshot, Excerpt: null };
        }
        return { SourceEntityName: 'MJ: Conversation Details', SourceRecordID: s.SourceConversationDetailID ?? '', Label: `Conversation Detail (${s.Role})`, AuthorityTier: s.TrustTierAtSnapshot, Excerpt: null };
    });
}

async function loadProposalDependents(
    proposal: MJAIAgentLearningCycleProposalEntity,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<CanonReviewBriefDependent[]> {
    const targetConceptId = proposal.AppliedGraphConceptID?.trim();
    if (!targetConceptId) {
        return [];
    }
    const rv = RunView.FromMetadataProvider(provider);
    const escaped = EscapeSQLString(targetConceptId);
    const res = await rv.RunView<Pick<MJGraphEdgeEntity, 'ID' | 'EdgeType' | 'SourceRecordID' | 'TargetRecordID'>>(
        {
            EntityName: GRAPH_EDGES_ENTITY,
            Fields: ['ID', 'EdgeType', 'SourceRecordID', 'TargetRecordID'],
            ExtraFilter: `([SourceRecordID] = '${escaped}' OR [TargetRecordID] = '${escaped}') AND [Status] IN ('Approved', 'Provisional')`,
            MaxRows: 25,
            ResultType: 'simple',
            BypassCache: true,
        },
        contextUser,
    );
    if (!res.Success || !res.Results) {
        return [];
    }
    return res.Results.map((e) => ({
        Kind: 'GraphEdge',
        ID: e.ID,
        Name: e.EdgeType ?? 'Edge',
        Relationship: e.EdgeType ?? 'Related',
    }));
}

async function computeReadOnlyAutonomySuggestions(
    graphIds: readonly string[],
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<DecisionClassAutonomySuggestion[]> {
    if (!provider.EntityByName?.(GRAPH_DECISION_CLASSES_ENTITY)) {
        return [];
    }
    const rv = RunView.FromMetadataProvider(provider);
    const graphList = graphIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
    const graphsEntityId = provider.EntityByName?.(GRAPHS_ENTITY)?.ID ?? null;
    const scopeClause = graphsEntityId ? `[PrimaryScopeEntityID] = '${EscapeSQLString(graphsEntityId)}' AND ` : '';

    const [classRes, propRes] = await rv.RunViews(
        [
            {
                EntityName: GRAPH_DECISION_CLASSES_ENTITY,
                Fields: ['GraphID', 'DecisionClass', 'Mode'],
                ExtraFilter: `[GraphID] IN (${graphList})`,
                MaxRows: 500,
                ResultType: 'simple',
                BypassCache: true,
            },
            {
                EntityName: PROPOSAL_LEDGER_ENTITY,
                Fields: ['ID', 'PrimaryScopeRecordID', 'ProposalType', 'AppliedGraphConceptID', 'AIReviewerDecision', 'Status', 'ApprovalRequestID'],
                ExtraFilter: `${scopeClause}[PrimaryScopeRecordID] IN (${graphList}) AND [AIReviewerDecision] IS NOT NULL AND [Status] IN ('Applied', 'Rejected')`,
                MaxRows: 500,
                ResultType: 'simple',
                BypassCache: true,
            },
        ],
        contextUser,
    );

    const classes = classRes.Success ? (classRes.Results as Pick<MJGraphDecisionClassEntity, 'GraphID' | 'DecisionClass' | 'Mode'>[]) : [];
    const settledProposals = propRes.Success
        ? (propRes.Results as Pick<
              MJAIAgentLearningCycleProposalEntity,
              'ID' | 'PrimaryScopeRecordID' | 'ProposalType' | 'AppliedGraphConceptID' | 'AIReviewerDecision' | 'Status' | 'ApprovalRequestID'
          >[])
        : [];
    if (classes.length === 0) {
        return [];
    }

    // Only count human-settled decisions (`ResponseByUserID IS NOT NULL`), excluding auto-promotions.
    const requestIds = Array.from(new UUIDSet(settledProposals.map((p) => p.ApprovalRequestID).filter((id): id is string => Boolean(id))));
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
        if (reqRes.Success) {
            for (const r of reqRes.Results ?? []) {
                if (r.ID && r.ResponseByUserID) humanRequestIds.Add(r.ID);
            }
        }
    }

    const conceptIds = Array.from(new UUIDSet(settledProposals.map((p) => p.AppliedGraphConceptID).filter((id): id is string => Boolean(id))));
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
        if (cRes.Success) {
            for (const c of cRes.Results ?? []) {
                if (c.ID && c.ConceptType) conceptTypeById.Set(c.ID, c.ConceptType);
            }
        }
    }

    const countsByKey = new Map<string, { decisions: number; agreements: number }>();
    for (const p of settledProposals) {
        if (!p.ApprovalRequestID || !humanRequestIds.Has(p.ApprovalRequestID) || !p.PrimaryScopeRecordID || !p.AIReviewerDecision) {
            continue;
        }
        const conceptType = p.AppliedGraphConceptID ? (conceptTypeById.Get(p.AppliedGraphConceptID) ?? null) : null;
        const classKey = FormatDecisionClassKey(p.ProposalType, conceptType).toLowerCase();
        const bucketKey = `${p.PrimaryScopeRecordID.toLowerCase()}::${classKey}`;
        const cur = countsByKey.get(bucketKey) ?? { decisions: 0, agreements: 0 };
        cur.decisions++;
        const agreed =
            p.Status === 'Applied'
                ? p.AIReviewerDecision === 'Approve'
                : p.AIReviewerDecision === 'Reject' || p.AIReviewerDecision === 'Needs Revision';
        if (agreed) cur.agreements++;
        countsByKey.set(bucketKey, cur);
    }

    const records: DecisionClassAgreementRecord[] = classes.map((c) => {
        const stats = countsByKey.get(`${c.GraphID.toLowerCase()}::${c.DecisionClass.trim().toLowerCase()}`) ?? {
            decisions: 0,
            agreements: 0,
        };
        return {
            GraphID: c.GraphID,
            DecisionClass: c.DecisionClass,
            CurrentMode: c.Mode,
            DecisionCount: stats.decisions,
            AgreementCount: stats.agreements,
        };
    });

    return ComputeDecisionClassAutonomySuggestionsFromSettings(records, contextUser, provider);
}
