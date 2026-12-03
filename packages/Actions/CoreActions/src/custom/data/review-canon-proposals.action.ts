import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { LogError } from '@memberjunction/core';
import {
    CanonGraphEngine,
    GraphEngine,
    type DecisionClassAutonomySuggestion,
    type ExpiredProvisionalProcessingResult,
} from '@memberjunction/core-entities';
import {
    ResetFailedCanonProposalReview,
    RunCanonProposalReviewBatch,
    type CanonProposalReviewBatchCaps,
    type CanonProposalReviewBatchItemOutcome,
    type CanonProposalReviewBatchSkippedItem,
    type CanonProposalReviewExpiryError,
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
    SkippedCount?: number;
    AttemptCapReachedCount?: number;
    PendingRemainingCount?: number;
    NonGraphScopeCount?: number;
    FailedReviewCount?: number;
    ExpiredProvisionalRaisedCount?: number;
    CapsApplied?: CanonProposalReviewBatchCaps;
    Items?: readonly CanonProposalReviewBatchItemOutcome[];
    SkippedItems?: readonly CanonProposalReviewBatchSkippedItem[];
    ExpiredProvisionalResults?: readonly ExpiredProvisionalProcessingResult[];
    ExpiryErrors?: readonly CanonProposalReviewExpiryError[];
    AutonomySuggestions?: readonly DecisionClassAutonomySuggestion[];
}

/**
 * Action `Review Canon Proposals` (Wave 5 Slice 5.2 / Findings 594–596, 609, 633, 728–735, 749, 750):
 * Runs the independent Canon Proposal AI Reviewer across open `Awaiting Approval` proposals using
 * the dedicated `'Canon Proposal Reviewer'` configuration (no caller-supplied model override per
 * Finding 734), evaluates governed automatic promotion, optionally processes expired D28 Provisional
 * items (`RunProvisionalExpiry`, independently toggleable from `RunAIReview` per Finding 749), and
 * computes read-only D41 blind-sample autonomy suggestions.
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
            const provider = params.Provider ?? params.ContextUser.OwningProvider;
            if (!provider) {
                return {
                    Success: false,
                    ResultCode: 'MISSING_PROVIDER',
                    Message: 'No metadata provider available to run Review Canon Proposals.',
                };
            }
            await CanonGraphEngine.Instance.EnsureConfigured(params.ContextUser, provider);

            const resetProposalId = GetGraphActionString(params, 'ResetProposalID');
            const graphName = GetGraphActionString(params, 'GraphName');
            const proposalId = GetGraphActionString(params, 'ProposalID');
            const hasExplicitMax = params.Params?.some((p) => p.Name === 'MaxProposals' && p.Value != null && String(p.Value).trim() !== '');
            const maxProposals = hasExplicitMax ? GetGraphActionNumber(params, 'MaxProposals', 20) : undefined;
            const autoPromote = GetGraphActionBoolean(params, 'AutoPromote', true);
            const runAIReview = GetGraphActionBoolean(params, 'RunAIReview', true);
            const runProvisionalExpiry = GetGraphActionBoolean(params, 'RunProvisionalExpiry', true);

            let resetCommitted = false;
            const withResetPrefix = (msg: string): string =>
                resetCommitted ? `Reset proposal '${resetProposalId}' to Pending; ${msg}` : msg;
            try {
                if (resetProposalId) {
                    await ResetFailedCanonProposalReview(resetProposalId, params.ContextUser, provider);
                    resetCommitted = true;
                    // Finding 842: when caller requested reset-only (RunAIReview=false, RunProvisionalExpiry=false),
                    // return immediately after committing the reset so a batch step cannot report a false failure.
                    if (!runAIReview && !runProvisionalExpiry) {
                        SetGraphActionOutput(params, 'ReviewedCount', 0);
                        SetGraphActionOutput(params, 'AutoPromotedCount', 0);
                        SetGraphActionOutput(params, 'ExpiredProvisionalRaisedCount', 0);
                        return {
                            Success: true,
                            ResultCode: 'SUCCESS',
                            Message: `Reset AI review state for proposal '${resetProposalId}' to Pending.`,
                            ReviewedCount: 0,
                            AutoPromotedCount: 0,
                            FailedCount: 0,
                            SkippedCount: 0,
                            AttemptCapReachedCount: 0,
                            PendingRemainingCount: 0,
                            NonGraphScopeCount: 0,
                            FailedReviewCount: 0,
                            ExpiredProvisionalRaisedCount: 0,
                        };
                    }
                }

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
                            Message: withResetPrefix(
                                `Graph '${graphName}' was not found, is not active, or caller lacks Use permission.`,
                            ),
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
                            Message: withResetPrefix('No active graphs available with Use permission for caller.'),
                        };
                    }
                }

                const batchResult = await RunCanonProposalReviewBatch({
                    GraphIDs: graphIds,
                    ProposalID: proposalId ?? null,
                    MaxProposals: maxProposals,
                    RunAIReview: runAIReview,
                    RunProvisionalExpiry: runProvisionalExpiry,
                    AutoPromote: autoPromote,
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

                // Finding 732 & 842: surface both AI-review failures AND provisional-expiry errors as PARTIAL_FAILURE,
                // clearly noting if ResetProposalID already committed before a batch failure.
                const hasFailures = batchResult.FailedCount > 0 || batchResult.ExpiryErrors.length > 0;
                return {
                    Success: !hasFailures,
                    ResultCode: hasFailures ? 'PARTIAL_FAILURE' : 'SUCCESS',
                    Message: withResetPrefix(
                        `Reviewed ${batchResult.ReviewedCount} proposal(s) (${batchResult.AutoPromotedCount} auto-promoted, ` +
                        `${batchResult.FailedCount} failed, ${batchResult.PendingRemainingCount} pending remaining); ` +
                        `raised ${expiredRaisedCount} expired-Provisional ratification request(s)` +
                        (batchResult.ExpiryErrors.length > 0 ? ` (${batchResult.ExpiryErrors.length} expiry error(s)).` : '.'),
                    ),
                    ReviewedCount: batchResult.ReviewedCount,
                    AutoPromotedCount: batchResult.AutoPromotedCount,
                    FailedCount: batchResult.FailedCount,
                    SkippedCount: batchResult.SkippedCount,
                    AttemptCapReachedCount: batchResult.AttemptCapReachedCount,
                    PendingRemainingCount: batchResult.PendingRemainingCount,
                    NonGraphScopeCount: batchResult.NonGraphScopeCount,
                    FailedReviewCount: batchResult.FailedReviewCount,
                    ExpiredProvisionalRaisedCount: expiredRaisedCount,
                    CapsApplied: batchResult.CapsApplied,
                    Items: batchResult.Items,
                    SkippedItems: batchResult.SkippedItems,
                    ExpiredProvisionalResults: batchResult.ExpiredProvisionalResults,
                    ExpiryErrors: batchResult.ExpiryErrors,
                    AutonomySuggestions: batchResult.AutonomySuggestions,
                };
            } catch (error: unknown) {
                const msg = error instanceof Error ? error.message : String(error);
                LogError(`ReviewCanonProposalsAction failed: ${msg}`);
                return {
                    Success: false,
                    ResultCode: 'UNEXPECTED_ERROR',
                    Message: withResetPrefix(`Review Canon Proposals failed: ${msg}`),
                };
            }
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
