import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { RunActionParams } from '@memberjunction/actions-base';
import { CanonGraphEngine, GraphEngine, type MJGraphEntity } from '@memberjunction/core-entities';
import * as aiAgents from '@memberjunction/ai-agents';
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

describe('ReviewCanonProposalsAction (Findings 633, 594-596, 609)', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        vi.spyOn(CanonGraphEngine.Instance, 'EnsureConfigured').mockResolvedValue(undefined);
    });

    it('requires Use (Execute) permission on the target graph and delegates to RunCanonProposalReviewBatch', async () => {
        const getGraphSpy = vi.spyOn(GraphEngine.Instance, 'GetGraphForUser').mockResolvedValue(canon);
        const batchSpy = vi.spyOn(aiAgents, 'RunCanonProposalReviewBatch').mockResolvedValue({
            ReviewedCount: 2,
            AutoPromotedCount: 1,
            FailedCount: 0,
            Items: [],
            ExpiredProvisionalResults: [
                {
                    GraphID: canon.ID,
                    CheckedCount: 1,
                    ExpiredCount: 1,
                    RaisedProposalIDs: ['p-exp-1'],
                    RaisedApprovalRequestIDs: ['r-exp-1'],
                    SkippedAlreadyOpenCount: 0,
                },
            ],
            AutonomySuggestions: [],
        });

        const params = [
            { Name: 'GraphName', Type: 'Input' as const, Value: 'MJ Canon' },
            { Name: 'MaxProposals', Type: 'Input' as const, Value: 10 },
            { Name: 'AutoPromote', Type: 'Input' as const, Value: true },
        ];
        const provider = {} as unknown as IMetadataProvider;
        const result = await new TestableReviewCanonProposalsAction().RunForTest({
            ContextUser: caller,
            Provider: provider,
            Params: params,
        } as unknown as RunActionParams);

        expect(getGraphSpy).toHaveBeenCalledWith('MJ Canon', caller, undefined, provider, 'Execute');
        expect(batchSpy).toHaveBeenCalledTimes(1);
        expect(result.Success).toBe(true);
        expect(result.ResultCode).toBe('SUCCESS');
        expect(result.ReviewedCount).toBe(2);
        expect(result.AutoPromotedCount).toBe(1);
        expect(result.ExpiredProvisionalRaisedCount).toBe(1);
    });

    it('refuses with GRAPH_NOT_FOUND when caller lacks Use permission on target graph', async () => {
        vi.spyOn(GraphEngine.Instance, 'GetGraphForUser').mockResolvedValue(undefined);
        const batchSpy = vi.spyOn(aiAgents, 'RunCanonProposalReviewBatch');

        const result = await new TestableReviewCanonProposalsAction().RunForTest({
            ContextUser: caller,
            Provider: {} as unknown as IMetadataProvider,
            Params: [{ Name: 'GraphName', Type: 'Input' as const, Value: 'Restricted Graph' }],
        } as unknown as RunActionParams);

        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe('GRAPH_NOT_FOUND');
        expect(batchSpy).not.toHaveBeenCalled();
    });
});
