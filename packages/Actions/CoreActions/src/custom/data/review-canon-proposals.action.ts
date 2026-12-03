import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { LogError, Metadata } from '@memberjunction/core';
import {
    CanonGraphEngine,
    GraphEngine,
    type DecisionClassAutonomySuggestion,
    type ExpiredProvisionalProcessingResult,
} from '@memberjunction/core-entities';
import {
    RunCanonProposalReviewBatch,
    type CanonProposalReviewBatchItemOutcome,
} from '@memberjunction/ai-agents';
import { RegisterClass } from '@memberjunction/global';
import {
    GetGraphActionBoolean,
    GetGraphActionNumber,
    GetGraphActionString,
    SetGraphActionOutput,
} from './graph-action-params';

/** Result returned by {@link ReviewCanonProposalsAction}. */
export interface ReviewCanonProposalsActionResult extends ActionResultSimple {
    ReviewedCount?: number;
    AutoPromotedCount?: number;
    FailedCount?: number;
    ExpiredProvisionalRaisedCount?: number;
    Items?: readonly CanonProposalReviewBatchItemOutcome[];
    ExpiredProvisionalResults?: readonly ExpiredProvisionalProcessingResult[];
    AutonomySuggestions?: readonly DecisionClassAutonomySuggestion[];
}

/**
 * Action `Review Canon Proposals` (Wave 5 Slice 5.2 / Findings 594, 595, 596, 609, 633):
 * Runs the independent Canon Proposal AI Reviewer across open `Awaiting Approval` proposals,
 * evaluates governed automatic promotion (`ApplyAutomaticProposalPromotion`), processes expired
 * D28 Provisional items (`ProcessExpiredProvisionalProposals`), and computes read-only D41
 * autonomy suggestions (`ComputeDecisionClassAutonomySuggestionsFromSettings`).
 *
 * Requires `Use` (`'Execute'`) permission on every target graph (A36).
 */
@RegisterClass(BaseAction, 'Review Canon Proposals')
export class ReviewCanonProposalsAction extends BaseAction {
    protected async InternalRunAction(params: RunActionParams): Promise<ReviewCanonProposalsActionResult> {
        try {
            if (!params.ContextUser) {
                return {
                    Success: false,
                    ResultCode: 'MISSING_PARAMETER',
                    Message: 'ContextUser is required to run Review Canon Proposals.',
                };
            }
            const provider = params.Provider ?? Metadata.Provider;
            await CanonGraphEngine.Instance.EnsureConfigured(params.ContextUser, provider);

            const graphName = GetGraphActionString(params, 'GraphName');
            const proposalId = GetGraphActionString(params, 'ProposalID');
            const maxProposals = GetGraphActionNumber(params, 'MaxProposals', 20);
            const autoPromote = GetGraphActionBoolean(params, 'AutoPromote', true);
            const reviewerModelId = GetGraphActionString(params, 'ReviewerModelID');

            const graphIds: string[] = [];
            if (graphName) {
                const graph = await GraphEngine.Instance.GetGraphForUser(
                    graphName,
                    params.ContextUser,
                    undefined,
                    provider,
                    'Execute',
                );
                if (!graph) {
                    return {
                        Success: false,
                        ResultCode: 'GRAPH_NOT_FOUND',
                        Message: `Graph '${graphName}' was not found, is not active, or caller lacks Use permission.`,
                    };
                }
                graphIds.push(graph.ID);
            } else {
                const activeGraphs = (GraphEngine.Instance.Graphs ?? []).filter((g) => g.Status === 'Active');
                for (const g of activeGraphs) {
                    if (await GraphEngine.Instance.CanUserUseGraph(params.ContextUser, g.ID, provider)) {
                        graphIds.push(g.ID);
                    }
                }
                if (graphIds.length === 0) {
                    return {
                        Success: false,
                        ResultCode: 'GRAPH_NOT_FOUND',
                        Message: 'No active graphs available with Use permission for caller.',
                    };
                }
            }

            const batchResult = await RunCanonProposalReviewBatch({
                GraphIDs: graphIds,
                ProposalID: proposalId ?? null,
                MaxProposals: maxProposals,
                AutoPromote: autoPromote,
                ReviewerModelID: reviewerModelId ?? null,
                ContextUser: params.ContextUser,
                Provider: provider,
            });

            const expiredRaisedCount = batchResult.ExpiredProvisionalResults.reduce(
                (sum, r) => sum + r.RaisedProposalIDs.length,
                0,
            );
            SetGraphActionOutput(params, 'ReviewedCount', batchResult.ReviewedCount);
            SetGraphActionOutput(params, 'AutoPromotedCount', batchResult.AutoPromotedCount);
            SetGraphActionOutput(params, 'ExpiredProvisionalRaisedCount', expiredRaisedCount);

            const hasFailures = batchResult.FailedCount > 0;
            return {
                Success: !hasFailures,
                ResultCode: hasFailures ? 'PARTIAL_FAILURE' : 'SUCCESS',
                Message:
                    `Reviewed ${batchResult.ReviewedCount} proposal(s) (${batchResult.AutoPromotedCount} auto-promoted, ` +
                    `${batchResult.FailedCount} failed); raised ${expiredRaisedCount} expired-Provisional ratification request(s).`,
                ReviewedCount: batchResult.ReviewedCount,
                AutoPromotedCount: batchResult.AutoPromotedCount,
                FailedCount: batchResult.FailedCount,
                ExpiredProvisionalRaisedCount: expiredRaisedCount,
                Items: batchResult.Items,
                ExpiredProvisionalResults: batchResult.ExpiredProvisionalResults,
                AutonomySuggestions: batchResult.AutonomySuggestions,
            };
        } catch (error: unknown) {
            const msg = error instanceof Error ? error.message : String(error);
            LogError(`ReviewCanonProposalsAction failed: ${msg}`);
            return {
                Success: false,
                ResultCode: 'UNEXPECTED_ERROR',
                Message: `Review Canon Proposals failed: ${msg}`,
            };
        }
    }
}
