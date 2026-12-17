import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { RunActionParams } from '@memberjunction/actions-base';
import { CanonGraphEngine, GraphEngine, type MJGraphEntity } from '@memberjunction/core-entities';

const runBatchMock = vi.hoisted(() => vi.fn());
const resetReviewMock = vi.hoisted(() => vi.fn());
const runReplayMock = vi.hoisted(() => vi.fn());

vi.mock('@memberjunction/ai-agents', () => ({
    RunCanonProposalReviewBatch: runBatchMock,
    ResetFailedCanonProposalReview: resetReviewMock,
    RunCanonProposalReplayVerification: runReplayMock,
}));

import {
    ReviewCanonProposalsAction,
    type ReviewCanonProposalsActionResult,
} from '../custom/data/review-canon-proposals.action';

const caller = { ID: 'u-1', Name: 'Steward 1', UserRoles: [] } as unknown as UserInfo;
const canon = { ID: 'g-canon', Name: 'MJ Canon', Status: 'Active' } as unknown as MJGraphEntity;

class TestableReviewCanonProposalsAction extends ReviewCanonProposalsAction {
    public async RunForTest(params: RunActionParams): Promise<ReviewCanonProposalsActionResult> {
        return this.InternalRunAction(params);
    }
}

describe('ReviewCanonProposalsAction (Findings 633, 594–596, 609, 732, 734, 746 & 749)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.restoreAllMocks();
        vi.spyOn(CanonGraphEngine.Instance, 'EnsureConfigured').mockResolvedValue(undefined);
    });

    it('requires Use (Execute) permission, forwards exact batch args without caller ReviewerModelID, and maps outputs', async () => {
        const getGraphSpy = vi.spyOn(GraphEngine.Instance, 'GetGraphForUser').mockResolvedValue(canon);
        runBatchMock.mockResolvedValue({
            ReviewedCount: 2,
            AutoPromotedCount: 1,
            FailedCount: 0,
            SkippedCount: 0,
            AttemptCapReachedCount: 0,
            PendingRemainingCount: 3,
            NonGraphScopeCount: 1,
            FailedReviewCount: 2,
            CapsApplied: {
                DefaultBatchSize: 20,
                MaxBatchSize: 100,
                EffectiveBatchSize: 10,
                MaxEvidenceLinks: 50,
                MaxDependents: 25,
                MaxReviewAttempts: 3,
                MaxAutonomyHistoryRows: 500,
            },
            AutonomyHistoryTruncated: false,
            Items: [],
            SkippedItems: [],
            ExpiredProvisionalResults: [
                {
                    GraphID: canon.ID,
                    CheckedCount: 1,
                    ExpiredCount: 1,
                    RaisedProposalIDs: ['p-exp-1'],
                    RaisedApprovalRequestIDs: ['r-exp-1'],
                    SkippedAlreadyOpenCount: 0,
                    HasMore: false,
                    MaxRowsCap: 100,
                },
            ],
            ExpiryErrors: [],
            AutonomySuggestions: [],
        });

        const provider = {} as unknown as IMetadataProvider;
        const result = await new TestableReviewCanonProposalsAction().RunForTest({
            ContextUser: caller,
            Provider: provider,
            Params: [
                { Name: 'GraphName', Type: 'Input' as const, Value: 'MJ Canon' },
                { Name: 'MaxProposals', Type: 'Input' as const, Value: 10 },
                { Name: 'AutoPromote', Type: 'Input' as const, Value: false },
                { Name: 'RunAIReview', Type: 'Input' as const, Value: true },
                { Name: 'RunProvisionalExpiry', Type: 'Input' as const, Value: false },
            ],
        } as unknown as RunActionParams);

        expect(getGraphSpy).toHaveBeenCalledWith('MJ Canon', caller, undefined, provider, 'Execute');
        expect(runBatchMock).toHaveBeenCalledTimes(1);
        expect(runBatchMock).toHaveBeenCalledWith({
            GraphIDs: [canon.ID],
            ProposalID: null,
            MaxProposals: 10,
            RunAIReview: true,
            RunProvisionalExpiry: false,
            AutoPromote: false,
            ContextUser: caller,
            Provider: provider,
        });
        expect(result.Success).toBe(true);
        expect(result.ResultCode).toBe('SUCCESS');
        expect(result.ReviewedCount).toBe(2);
        expect(result.AutoPromotedCount).toBe(1);
        expect(result.PendingRemainingCount).toBe(3);
        expect(result.NonGraphScopeCount).toBe(1);
        expect(result.FailedReviewCount).toBe(2);
        expect(result.ExpiredProvisionalRaisedCount).toBe(1);
    });

    it('Finding 756: forwards ResetProposalID to ResetFailedCanonProposalReview before running batch', async () => {
        vi.spyOn(GraphEngine.Instance, 'GetGraphForUser').mockResolvedValue(canon);
        resetReviewMock.mockResolvedValue({ ProposalID: 'p-reset-1', Reset: true });
        runBatchMock.mockResolvedValue({
            ReviewedCount: 0,
            AutoPromotedCount: 0,
            FailedCount: 0,
            SkippedCount: 0,
            AttemptCapReachedCount: 0,
            PendingRemainingCount: 0,
            NonGraphScopeCount: 0,
            FailedReviewCount: 0,
            CapsApplied: { DefaultBatchSize: 20, MaxBatchSize: 100, EffectiveBatchSize: 20, MaxEvidenceLinks: 50, MaxDependents: 25, MaxReviewAttempts: 3, MaxAutonomyHistoryRows: 500 },
            AutonomyHistoryTruncated: false,
            Items: [],
            SkippedItems: [],
            ExpiredProvisionalResults: [],
            ExpiryErrors: [],
            AutonomySuggestions: [],
        });

        const provider = {} as unknown as IMetadataProvider;
        const result = await new TestableReviewCanonProposalsAction().RunForTest({
            ContextUser: caller,
            Provider: provider,
            Params: [
                { Name: 'GraphName', Type: 'Input' as const, Value: 'MJ Canon' },
                { Name: 'ResetProposalID', Type: 'Input' as const, Value: 'p-reset-1' },
            ],
        } as unknown as RunActionParams);

        expect(resetReviewMock).toHaveBeenCalledWith('p-reset-1', caller, provider);
        expect(result.Success).toBe(true);
    });

    it('Finding 732: returns PARTIAL_FAILURE (Success: false) when ExpiryErrors is non-empty', async () => {
        vi.spyOn(GraphEngine.Instance, 'GetGraphForUser').mockResolvedValue(canon);
        runBatchMock.mockResolvedValue({
            ReviewedCount: 1,
            AutoPromotedCount: 0,
            FailedCount: 0,
            SkippedCount: 0,
            AttemptCapReachedCount: 0,
            PendingRemainingCount: 0,
            CapsApplied: { DefaultBatchSize: 20, MaxBatchSize: 100, EffectiveBatchSize: 20, MaxEvidenceLinks: 50, MaxDependents: 25, MaxReviewAttempts: 3, MaxAutonomyHistoryRows: 500 },
            AutonomyHistoryTruncated: false,
            Items: [],
            SkippedItems: [],
            ExpiredProvisionalResults: [],
            ExpiryErrors: [{ GraphID: canon.ID, ErrorMessage: 'expiry db timeout' }],
            AutonomySuggestions: [],
        });

        const result = await new TestableReviewCanonProposalsAction().RunForTest({
            ContextUser: caller,
            Provider: {} as unknown as IMetadataProvider,
            Params: [{ Name: 'GraphName', Type: 'Input' as const, Value: 'MJ Canon' }],
        } as unknown as RunActionParams);

        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe('PARTIAL_FAILURE');
        expect(result.ExpiryErrors).toHaveLength(1);
    });

    it('refuses with GRAPH_NOT_FOUND when caller lacks Use permission on target graph', async () => {
        vi.spyOn(GraphEngine.Instance, 'GetGraphForUser').mockResolvedValue(undefined);

        const result = await new TestableReviewCanonProposalsAction().RunForTest({
            ContextUser: caller,
            Provider: {} as unknown as IMetadataProvider,
            Params: [{ Name: 'GraphName', Type: 'Input' as const, Value: 'Restricted Graph' }],
        } as unknown as RunActionParams);

        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe('GRAPH_NOT_FOUND');
        expect(runBatchMock).not.toHaveBeenCalled();
    });

    it('Finding 906: prefixes committed ResetProposalID message on GRAPH_NOT_FOUND and UNEXPECTED_ERROR', async () => {
        resetReviewMock.mockResolvedValue({ ProposalID: 'p-reset-906', Reset: true });
        vi.spyOn(GraphEngine.Instance, 'GetGraphForUser').mockResolvedValueOnce(undefined);

        const notFoundRes = await new TestableReviewCanonProposalsAction().RunForTest({
            ContextUser: caller,
            Provider: {} as unknown as IMetadataProvider,
            Params: [
                { Name: 'GraphName', Type: 'Input' as const, Value: 'Restricted Graph' },
                { Name: 'ResetProposalID', Type: 'Input' as const, Value: 'p-reset-906' },
            ],
        } as unknown as RunActionParams);
        expect(notFoundRes.Success).toBe(false);
        expect(notFoundRes.ResultCode).toBe('GRAPH_NOT_FOUND');
        expect(notFoundRes.Message).toContain("Reset proposal 'p-reset-906' to Pending;");

        vi.spyOn(GraphEngine.Instance, 'GetGraphForUser').mockResolvedValueOnce(canon);
        runBatchMock.mockRejectedValueOnce(new Error('downstream batch crash'));
        const errRes = await new TestableReviewCanonProposalsAction().RunForTest({
            ContextUser: caller,
            Provider: {} as unknown as IMetadataProvider,
            Params: [
                { Name: 'GraphName', Type: 'Input' as const, Value: 'MJ Canon' },
                { Name: 'ResetProposalID', Type: 'Input' as const, Value: 'p-reset-906' },
            ],
        } as unknown as RunActionParams);
        expect(errRes.Success).toBe(false);
        expect(errRes.ResultCode).toBe('UNEXPECTED_ERROR');
        expect(errRes.Message).toContain("Reset proposal 'p-reset-906' to Pending;");
        expect(errRes.Message).toContain('downstream batch crash');
    });

    it('Findings 1186, 1189, 1193 & Decision A64: RunCounterfactualReplay requires ProposalID, derives graph from proposal, and never implicitly runs AutoPromote', async () => {
        const provider = {} as unknown as IMetadataProvider;
        const missingIdRes = await new TestableReviewCanonProposalsAction().RunForTest({
            ContextUser: caller,
            Provider: provider,
            Params: [{ Name: 'RunCounterfactualReplay', Type: 'Input' as const, Value: true }],
        } as unknown as RunActionParams);
        expect(missingIdRes.Success).toBe(false);
        expect(missingIdRes.ResultCode).toBe('MISSING_PROPOSAL_ID');
        expect(runReplayMock).not.toHaveBeenCalled();

        runReplayMock.mockResolvedValueOnce({
            Skipped: false,
            SkipReason: null,
            GraphID: canon.ID,
            GraphName: canon.Name,
            LoaderSummary: { Trials: [{ TrialID: 't1', Question: 'Q?' }], CapHit: false, CapReason: null, SettingsClamped: false, MaxTrialsApplied: 5, ScanLimitApplied: 50, ScannedContextItemsCount: 1, SkippedMissingQuestionCount: 0, SkippedUnauthorizedOrOtherGraphCount: 0 },
            VerificationResult: { ReplayTrialsCount: 1, ReplayWinsCount: 1, ReplayLossesCount: 0, ReplayTiesCount: 0, ReplayWinDelta: 1 },
        });
        const replayOnlyRes = await new TestableReviewCanonProposalsAction().RunForTest({
            ContextUser: caller,
            Provider: provider,
            Params: [
                { Name: 'RunCounterfactualReplay', Type: 'Input' as const, Value: true },
                { Name: 'ProposalID', Type: 'Input' as const, Value: 'prop-replay-1' },
                { Name: 'ReplayMaxTrials', Type: 'Input' as const, Value: 5 },
            ],
        } as unknown as RunActionParams);
        expect(replayOnlyRes.Success).toBe(true);
        expect(runReplayMock).toHaveBeenCalledWith({
            ProposalID: 'prop-replay-1',
            GraphID: undefined,
            MaxTrials: 5,
            ContextUser: caller,
            Provider: provider,
        });
        // Decision A64: replay-only invocation must NOT run batch review or AutoPromote!
        expect(runBatchMock).not.toHaveBeenCalled();

        // Finding 1198: RunCounterfactualReplay=true with explicit RunAIReview=false must STILL return replay-only
        // without falling through to batch or defaulting RunProvisionalExpiry=true across all graphs!
        runReplayMock.mockResolvedValueOnce({
            Skipped: true,
            SkipReason: 'No trials',
            GraphID: canon.ID,
            GraphName: canon.Name,
            LoaderSummary: { Trials: [], CapHit: false, CapReason: null, SettingsClamped: false, MaxTrialsApplied: 10, ScanLimitApplied: 100, ScannedContextItemsCount: 0, SkippedMissingQuestionCount: 0, SkippedUnauthorizedOrOtherGraphCount: 0 },
            VerificationResult: null,
        });
        const replayWithFalseReviewRes = await new TestableReviewCanonProposalsAction().RunForTest({
            ContextUser: caller,
            Provider: provider,
            Params: [
                { Name: 'RunCounterfactualReplay', Type: 'Input' as const, Value: true },
                { Name: 'ProposalID', Type: 'Input' as const, Value: 'prop-replay-false-flag' },
                { Name: 'RunAIReview', Type: 'Input' as const, Value: false },
            ],
        } as unknown as RunActionParams);
        expect(replayWithFalseReviewRes.Success).toBe(true);
        expect(runBatchMock).not.toHaveBeenCalled();

        // When caller ALSO asks for RunAIReview=true without explicit AutoPromote/RunProvisionalExpiry, both stay false
        vi.spyOn(GraphEngine.Instance, 'GetGraphForUser').mockResolvedValueOnce(canon);
        vi.spyOn(GraphEngine.Instance, 'GetGraphForUser').mockResolvedValueOnce(canon);
        runReplayMock.mockResolvedValueOnce({
            Skipped: true,
            SkipReason: 'No trials',
            GraphID: canon.ID,
            GraphName: canon.Name,
            LoaderSummary: { Trials: [], CapHit: false, CapReason: null, SettingsClamped: false, MaxTrialsApplied: 10, ScanLimitApplied: 100, ScannedContextItemsCount: 0, SkippedMissingQuestionCount: 0, SkippedUnauthorizedOrOtherGraphCount: 0 },
            VerificationResult: null,
        });
        runBatchMock.mockResolvedValueOnce({
            ReviewedCount: 1, AutoPromotedCount: 0, FailedCount: 0, SkippedCount: 0, AttemptCapReachedCount: 0,
            PendingRemainingCount: 0, NonGraphScopeCount: 0, FailedReviewCount: 0,
            CapsApplied: { DefaultBatchSize: 20, MaxBatchSize: 100, EffectiveBatchSize: 20, MaxEvidenceLinks: 50, MaxDependents: 25, MaxReviewAttempts: 3, MaxAutonomyHistoryRows: 500 },
            AutonomyHistoryTruncated: false, Items: [], SkippedItems: [], ExpiredProvisionalResults: [], ExpiryErrors: [], AutonomySuggestions: [],
        });
        await new TestableReviewCanonProposalsAction().RunForTest({
            ContextUser: caller,
            Provider: provider,
            Params: [
                { Name: 'GraphName', Type: 'Input' as const, Value: 'MJ Canon' },
                { Name: 'RunCounterfactualReplay', Type: 'Input' as const, Value: true },
                { Name: 'ProposalID', Type: 'Input' as const, Value: 'prop-replay-2' },
                { Name: 'RunAIReview', Type: 'Input' as const, Value: true },
            ],
        } as unknown as RunActionParams);
        expect(runBatchMock).toHaveBeenCalledWith(expect.objectContaining({ AutoPromote: false, RunProvisionalExpiry: false, RunAIReview: true }));
    });
});
