import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { IMetadataProvider, LogError, UserInfo } from '@memberjunction/core';
import {
    CanonGraphEngine,
    GraphEngine,
    type DecisionClassAutonomySuggestion,
    type ExpiredProvisionalProcessingResult,
} from '@memberjunction/core-entities';
import {
    ResetFailedCanonProposalReview,
    RunCanonProposalReplayVerification,
    RunCanonProposalReviewBatch,
    type CanonProposalReviewBatchCaps,
    type CanonProposalReviewBatchItemOutcome,
    type CanonProposalReviewBatchSkippedItem,
    type CanonProposalReviewExpiryError,
    type RunCanonProposalReplayVerificationResult,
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
    ReplayVerificationResult?: RunCanonProposalReplayVerificationResult | null;
}

interface ParsedReviewActionInputs {
    readonly ResetProposalID: string | null;
    readonly GraphName: string | null;
    readonly ProposalID: string | null;
    readonly MaxProposals: number | undefined;
    readonly AutoPromote: boolean;
    readonly HasExplicitAutoPromote: boolean;
    readonly RunAIReview: boolean;
    readonly HasExplicitRunAIReview: boolean;
    readonly RunProvisionalExpiry: boolean;
    readonly HasExplicitRunProvisionalExpiry: boolean;
    readonly RunCounterfactualReplay: boolean;
    readonly ReplayMaxTrials: number | undefined;
}

/**
 * Action `Review Canon Proposals` (Wave 5 Slice 5.2 / Findings 594–596, 609, 633, 728–735, 749, 750, 976):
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
    public static readonly AuthorizesCaller = true;
    protected async InternalRunAction(params: RunActionParams): Promise<ReviewCanonProposalsActionResult> {
        let resetCommitted = false;
        let committedResetProposalId = '';
        const withResetPrefix = (msg: string): string =>
            resetCommitted ? `Reset proposal '${committedResetProposalId}' to Pending; ${msg}` : msg;

        try {
            const contextCheck = this.validateContext(params);
            if ('ErrorResult' in contextCheck) return contextCheck.ErrorResult;
            const { User, Provider } = contextCheck;

            await CanonGraphEngine.Instance.EnsureConfigured(User, Provider);
            const inputs = this.parseActionInputs(params);

            if (inputs.ResetProposalID) {
                await ResetFailedCanonProposalReview(inputs.ResetProposalID, User, Provider);
                resetCommitted = true;
                committedResetProposalId = inputs.ResetProposalID;
                if (!inputs.RunAIReview && !inputs.RunProvisionalExpiry && !inputs.RunCounterfactualReplay) {
                    return this.buildResetOnlyResult(params, inputs.ResetProposalID);
                }
            }

            let replayVerificationResult: RunCanonProposalReplayVerificationResult | null = null;
            if (inputs.RunCounterfactualReplay) {
                if (!inputs.ProposalID) {
                    return {
                        Success: false,
                        ResultCode: 'MISSING_PROPOSAL_ID',
                        Message: withResetPrefix(
                            'RunCounterfactualReplay=true requires a non-empty ProposalID (Finding 1193).',
                        ),
                    };
                }
                let expectedGraphId: string | undefined;
                if (inputs.GraphName) {
                    const explicitGraph = await this.resolveTargetGraphIds(inputs.GraphName, User, Provider, withResetPrefix);
                    if ('ErrorResult' in explicitGraph) return explicitGraph.ErrorResult;
                    expectedGraphId = explicitGraph.GraphIDs[0];
                }
                replayVerificationResult = await RunCanonProposalReplayVerification({
                    ProposalID: inputs.ProposalID,
                    GraphID: expectedGraphId,
                    MaxTrials: inputs.ReplayMaxTrials,
                    ContextUser: User,
                    Provider: Provider,
                });
                // Decision A64 / Finding 1198: a replay request does NOT run batch review / expiry /
                // auto-promotion unless the caller explicitly passed at least one of those flags as true.
                const requestedBatchWork =
                    (inputs.HasExplicitRunAIReview && inputs.RunAIReview) ||
                    (inputs.HasExplicitRunProvisionalExpiry && inputs.RunProvisionalExpiry) ||
                    (inputs.HasExplicitAutoPromote && inputs.AutoPromote);
                if (!requestedBatchWork) {
                    return this.buildReplayOnlyResult(params, inputs.ProposalID, replayVerificationResult, withResetPrefix);
                }
            }

            const graphResolution = await this.resolveTargetGraphIds(inputs.GraphName, User, Provider, withResetPrefix);
            if ('ErrorResult' in graphResolution) return graphResolution.ErrorResult;

            const effectiveRunAIReview = inputs.RunCounterfactualReplay
                ? inputs.HasExplicitRunAIReview && inputs.RunAIReview
                : inputs.RunAIReview;
            const effectiveRunProvisionalExpiry = inputs.RunCounterfactualReplay
                ? inputs.HasExplicitRunProvisionalExpiry && inputs.RunProvisionalExpiry
                : inputs.RunProvisionalExpiry;
            const effectiveAutoPromote = inputs.RunCounterfactualReplay
                ? inputs.HasExplicitAutoPromote && inputs.AutoPromote
                : inputs.AutoPromote;

            const batchResult = await RunCanonProposalReviewBatch({
                GraphIDs: graphResolution.GraphIDs,
                ProposalID: inputs.ProposalID,
                MaxProposals: inputs.MaxProposals,
                RunAIReview: effectiveRunAIReview,
                RunProvisionalExpiry: effectiveRunProvisionalExpiry,
                AutoPromote: effectiveAutoPromote,
                ContextUser: User,
                Provider: Provider,
            });
            return {
                ...this.buildBatchActionResult(params, batchResult, withResetPrefix),
                ReplayVerificationResult: replayVerificationResult,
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
    }

    private validateContext(
        params: RunActionParams,
    ): { readonly User: UserInfo; readonly Provider: IMetadataProvider } | { readonly ErrorResult: ReviewCanonProposalsActionResult } {
        if (!params.ContextUser) {
            return {
                ErrorResult: {
                    Success: false,
                    ResultCode: 'MISSING_PARAMETER',
                    Message: 'ContextUser is required to run Review Canon Proposals.',
                },
            };
        }
        const provider = params.Provider ?? params.ContextUser.OwningProvider;
        if (!provider) {
            return {
                ErrorResult: {
                    Success: false,
                    ResultCode: 'MISSING_PROVIDER',
                    Message: 'No metadata provider available to run Review Canon Proposals.',
                },
            };
        }
        return { User: params.ContextUser, Provider: provider };
    }

    private parseActionInputs(params: RunActionParams): ParsedReviewActionInputs {
        const hasParam = (name: string): boolean =>
            Boolean(params.Params?.some((p) => p.Name === name && p.Value != null && String(p.Value).trim() !== ''));
        return {
            ResetProposalID: GetGraphActionString(params, 'ResetProposalID') ?? null,
            GraphName: GetGraphActionString(params, 'GraphName') ?? null,
            ProposalID: GetGraphActionString(params, 'ProposalID') ?? null,
            MaxProposals: hasParam('MaxProposals') ? GetGraphActionNumber(params, 'MaxProposals', 20) : undefined,
            AutoPromote: GetGraphActionBoolean(params, 'AutoPromote', true),
            HasExplicitAutoPromote: hasParam('AutoPromote'),
            RunAIReview: GetGraphActionBoolean(params, 'RunAIReview', true),
            HasExplicitRunAIReview: hasParam('RunAIReview'),
            RunProvisionalExpiry: GetGraphActionBoolean(params, 'RunProvisionalExpiry', true),
            HasExplicitRunProvisionalExpiry: hasParam('RunProvisionalExpiry'),
            RunCounterfactualReplay: GetGraphActionBoolean(params, 'RunCounterfactualReplay', false),
            ReplayMaxTrials: hasParam('ReplayMaxTrials') ? GetGraphActionNumber(params, 'ReplayMaxTrials', 10) : undefined,
        };
    }

    private buildReplayOnlyResult(
        params: RunActionParams,
        proposalId: string,
        replayResult: RunCanonProposalReplayVerificationResult,
        withResetPrefix: (msg: string) => string,
    ): ReviewCanonProposalsActionResult {
        SetGraphActionOutput(params, 'ReviewedCount', 0);
        SetGraphActionOutput(params, 'AutoPromotedCount', 0);
        SetGraphActionOutput(params, 'ExpiredProvisionalRaisedCount', 0);
        const msg = replayResult.Skipped
            ? `Counterfactual replay skipped for proposal '${proposalId}': ${replayResult.SkipReason ?? 'no eligible trials'}.`
            : `Counterfactual replay completed for proposal '${proposalId}' (${replayResult.VerificationResult?.ReplayTrialsCount ?? 0} trial(s), WinDelta=${replayResult.VerificationResult?.ReplayWinDelta ?? 0}).`;
        return {
            Success: true,
            ResultCode: 'SUCCESS',
            Message: withResetPrefix(msg),
            ReviewedCount: 0,
            AutoPromotedCount: 0,
            FailedCount: 0,
            SkippedCount: 0,
            AttemptCapReachedCount: 0,
            PendingRemainingCount: 0,
            NonGraphScopeCount: 0,
            FailedReviewCount: 0,
            ExpiredProvisionalRaisedCount: 0,
            ReplayVerificationResult: replayResult,
        };
    }

    private buildResetOnlyResult(params: RunActionParams, resetProposalId: string): ReviewCanonProposalsActionResult {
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

    private async resolveTargetGraphIds(
        graphName: string | null,
        user: UserInfo,
        provider: IMetadataProvider,
        withResetPrefix: (msg: string) => string,
    ): Promise<{ readonly GraphIDs: string[] } | { readonly ErrorResult: ReviewCanonProposalsActionResult }> {
        if (graphName) {
            const graph = await GraphEngine.Instance.GetGraphForUser(graphName, user, undefined, provider, 'Execute');
            if (!graph) {
                return {
                    ErrorResult: {
                        Success: false,
                        ResultCode: 'GRAPH_NOT_FOUND',
                        Message: withResetPrefix(`Graph '${graphName}' was not found, is not active, or caller lacks Use permission.`),
                    },
                };
            }
            return { GraphIDs: [graph.ID] };
        }

        const graphIds: string[] = [];
        const activeGraphs = (GraphEngine.Instance.Graphs ?? []).filter((g) => g.Status === 'Active');
        for (const g of activeGraphs) {
            if (await GraphEngine.Instance.CanUserUseGraph(user, g.ID, provider)) {
                graphIds.push(g.ID);
            }
        }
        if (graphIds.length === 0) {
            return {
                ErrorResult: {
                    Success: false,
                    ResultCode: 'GRAPH_NOT_FOUND',
                    Message: withResetPrefix('No active graphs available with Use permission for caller.'),
                },
            };
        }
        return { GraphIDs: graphIds };
    }

    private buildBatchActionResult(
        params: RunActionParams,
        batchResult: Awaited<ReturnType<typeof RunCanonProposalReviewBatch>>,
        withResetPrefix: (msg: string) => string,
    ): ReviewCanonProposalsActionResult {
        const expiredRaisedCount = batchResult.ExpiredProvisionalResults.reduce(
            (sum, r) => sum + r.RaisedProposalIDs.length,
            0,
        );
        SetGraphActionOutput(params, 'ReviewedCount', batchResult.ReviewedCount);
        SetGraphActionOutput(params, 'AutoPromotedCount', batchResult.AutoPromotedCount);
        SetGraphActionOutput(params, 'ExpiredProvisionalRaisedCount', expiredRaisedCount);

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
    }
}
