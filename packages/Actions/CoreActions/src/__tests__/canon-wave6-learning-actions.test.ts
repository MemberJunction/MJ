/**
 * @fileoverview Unit tests for Wave 6 learning actions in `@memberjunction/core-actions`:
 * - `RunCanonDreamingCycleAction`
 * - `RunCanonHarnessRefinerAction`
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunView, type EntityInfo, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { RunActionParams } from '@memberjunction/actions-base';
import {
    CanonDreamingCycleService,
    CanonHarnessRefinerService,
} from '@memberjunction/ai-agents';
import { RunCanonDreamingCycleAction } from '../custom/data/run-canon-dreaming-cycle.action';
import { RunCanonHarnessRefinerAction } from '../custom/data/run-canon-harness-refiner.action';

const { reserve, complete, release } = vi.hoisted(() => {
    const complete = vi.fn();
    const release = vi.fn();
    return { complete, release, reserve: vi.fn(async () => ({ Complete: complete, Release: release })) };
});
vi.mock('@memberjunction/ai-agents', async (importOriginal) => ({
    ...await importOriginal<typeof import('@memberjunction/ai-agents')>(),
    GetPromptUsagePolicy: () => ({ Reserve: reserve }),
}));

const AGENT_ID = '55555555-5555-4555-8555-555555555555';

function makeProvider(canCreate: boolean, canRead: boolean = true): IMetadataProvider {
    const fakeEntity = {
        GetUserPermisions: () => ({
            CanCreate: canCreate,
            CanRead: canRead,
            CanUpdate: canCreate,
            CanDelete: false,
        }),
    } as unknown as EntityInfo;
    return {
        EntityByName: () => fakeEntity,
    } as unknown as IMetadataProvider;
}

const standardUser = {
    ID: '11111111-1111-4111-8111-111111111111',
    Name: 'Restricted',
    Type: 'User',
    UserRoles: [],
} as unknown as UserInfo;

const ownerUser = {
    ID: '22222222-2222-4222-8222-222222222222',
    Name: 'Approver',
    Type: 'Owner',
    UserRoles: [],
} as unknown as UserInfo;

afterEach(() => {
    vi.restoreAllMocks();
});

describe('RunCanonDreamingCycleAction', () => {
    it('refuses restricted callers without Create permission on learning cycle entities before running', async () => {
        const runSpy = vi.spyOn(CanonDreamingCycleService.prototype, 'RunCycle');
        const params = new RunActionParams();
        params.ContextUser = standardUser;
        params.Provider = makeProvider(false, true);
        params.Params = [{ Name: 'AgentID', Type: 'Input', Value: AGENT_ID }];

        const action = new RunCanonDreamingCycleAction();
        const res = await action.Run(params);

        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('ACCESS_DENIED');
        expect(runSpy).not.toHaveBeenCalled();
    });

    it('refuses DryRun=true for UI/restricted callers lacking Create permission (prevents unprivileged LLM spend)', async () => {
        const runSpy = vi.spyOn(CanonDreamingCycleService.prototype, 'RunCycle');
        const params = new RunActionParams();
        params.ContextUser = standardUser;
        params.Provider = makeProvider(false, true);
        params.Params = [
            { Name: 'AgentID', Type: 'Input', Value: AGENT_ID },
            { Name: 'DryRun', Type: 'Input', Value: true },
        ];

        const action = new RunCanonDreamingCycleAction();
        const res = await action.Run(params);

        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('ACCESS_DENIED');
        expect(runSpy).not.toHaveBeenCalled();
    });

    it('refuses cross-user UserID scoping for non-Owner/non-Admin callers even when they have Create permission', async () => {
        const runSpy = vi.spyOn(CanonDreamingCycleService.prototype, 'RunCycle');
        const params = new RunActionParams();
        params.ContextUser = standardUser;
        params.Provider = makeProvider(true, true);
        params.Params = [
            { Name: 'AgentID', Type: 'Input', Value: AGENT_ID },
            { Name: 'UserID', Type: 'Input', Value: '99999999-9999-4999-8999-999999999999' },
        ];

        const action = new RunCanonDreamingCycleAction();
        const res = await action.Run(params);

        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('ACCESS_DENIED');
        expect(res.Message).toContain('cross-user UserID');
        expect(runSpy).not.toHaveBeenCalled();
    });

    it('invokes CanonDreamingCycleService for authorized callers and reports COST_CAP_REACHED + PromptRunIDs', async () => {
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockResolvedValue({ Success: true, Results: [{ ID: AGENT_ID }] }),
        } as unknown as RunView);
        const runSpy = vi.spyOn(CanonDreamingCycleService.prototype, 'RunCycle').mockResolvedValue({
            Executed: true,
            LearningCycleID: 'cycle-1',
            SamplesProcessed: 2,
            ProposalsGenerated: 1,
            ProposalsFilteredOut: 0,
            TotalCostUSD: 0.11,
            MaxCostUSD: 0.1,
            StoppedAtCostCap: true,
            StoppedForUnknownCost: false,
            SampleScanLimitHit: false,
            MaxSampleScanRows: 100,
            CapsHit: ['maxDreamCycleCostUSD'],
            PromptRunIDs: ['run-dream-1', 'run-dream-2'],
            Outcomes: [],
        });

        const params = new RunActionParams();
        params.ContextUser = ownerUser;
        params.Provider = makeProvider(true, true);
        params.Params = [
            { Name: 'AgentID', Type: 'Input', Value: AGENT_ID },
            { Name: 'MaxCostUSD', Type: 'Input', Value: 0.1 },
        ];

        const action = new RunCanonDreamingCycleAction();
        const res = await action.Run(params);

        expect(res.Success).toBe(true);
        expect(res.ResultCode).toBe('COST_CAP_REACHED');
        expect(runSpy).toHaveBeenCalledWith(
            expect.objectContaining({ AgentID: AGENT_ID, MaxCostUSD: 0.1, DryRun: false }),
            ownerUser,
            params.Provider,
        );
        expect(params.Params.find((p) => p.Name === 'LearningCycleID')?.Value).toBe('cycle-1');
        expect(params.Params.find((p) => p.Name === 'StoppedAtCostCap')?.Value).toBe(true);
        expect(params.Params.find((p) => p.Name === 'PromptRunIDsJSON')?.Value).toBe(
            JSON.stringify(['run-dream-1', 'run-dream-2']),
        );
    });
});

describe('RunCanonHarnessRefinerAction', () => {
    it('refuses restricted callers without Create permission on learning cycle entities before running (including DryRun=true)', async () => {
        const runSpy = vi.spyOn(CanonHarnessRefinerService.prototype, 'RunRefinement');
        const params = new RunActionParams();
        params.ContextUser = standardUser;
        params.Provider = makeProvider(false, true);
        params.Params = [{ Name: 'TargetAgentID', Type: 'Input', Value: AGENT_ID }];

        const action = new RunCanonHarnessRefinerAction();
        const res = await action.Run(params);

        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('ACCESS_DENIED');
        expect(runSpy).not.toHaveBeenCalled();

        const dryParams = new RunActionParams();
        dryParams.ContextUser = standardUser;
        dryParams.Provider = makeProvider(false, true);
        dryParams.Params = [
            { Name: 'TargetAgentID', Type: 'Input', Value: AGENT_ID },
            { Name: 'DryRun', Type: 'Input', Value: true },
        ];
        const dryRes = await action.Run(dryParams);
        expect(dryRes.Success).toBe(false);
        expect(dryRes.ResultCode).toBe('ACCESS_DENIED');
        expect(runSpy).not.toHaveBeenCalled();
    });

    it('refuses cross-user RequestForUserID for non-Owner/non-Admin callers even with Create permission', async () => {
        const runSpy = vi.spyOn(CanonHarnessRefinerService.prototype, 'RunRefinement');
        const params = new RunActionParams();
        params.ContextUser = standardUser;
        params.Provider = makeProvider(true, true);
        params.Params = [
            { Name: 'TargetAgentID', Type: 'Input', Value: AGENT_ID },
            { Name: 'RequestForUserID', Type: 'Input', Value: '99999999-9999-4999-8999-999999999999' },
        ];

        const action = new RunCanonHarnessRefinerAction();
        const res = await action.Run(params);

        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('ACCESS_DENIED');
        expect(res.Message).toContain('cross-user RequestForUserID');
        expect(runSpy).not.toHaveBeenCalled();
    });

    it('invokes CanonHarnessRefinerService for authorized callers and reports PromptRunIDs and cost cap status', async () => {
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockResolvedValue({ Success: true, Results: [{ ID: AGENT_ID }] }),
        } as unknown as RunView);
        const runSpy = vi.spyOn(CanonHarnessRefinerService.prototype, 'RunRefinement').mockResolvedValue({
            Executed: true,
            LearningCycleID: 'cycle-ref-1',
            PriorMemoryCount: 1,
            ProposalsRecorded: 1,
            TotalCostUSD: 0.08,
            MaxCostUSD: 0.07,
            StoppedAtCostCap: true,
            StoppedForUnknownCost: false,
            CapsHit: ['maxHarnessRefinerCostUSD'],
            PromptRunIDs: ['run-ref-prop-1', 'run-ref-judge-1'],
            Outcomes: [
                {
                    Title: 'Tighten prompt',
                    Accepted: true,
                    Probe: {
                        TrialsCount: 1,
                        CandidateWins: 1,
                        BaselineWins: 0,
                        Ties: 0,
                        ObservedEffect: 1,
                        OrderConsistentTrials: 1,
                        JudgePromptRunIDs: ['run-ref-judge-1'],
                        StoppedAtCostCap: true,
                        StoppedForUnknownCost: false,
                    },
                    SupersedesProposalID: null,
                    ReVerifiedForModelChange: false,
                    TrustCeiling: {
                        RequestedCeiling: 'Verified Active',
                        EffectiveCeiling: 'Verified Active',
                        MaxAllowedStatus: 'Canonical',
                        CanRiseAboveProvisional: true,
                        Downgraded: false,
                    },
                    ProposalID: 'prop-ref-1',
                    PromptRunIDs: ['run-ref-prop-1', 'run-ref-judge-1'],
                },
            ],
        });

        const params = new RunActionParams();
        params.ContextUser = ownerUser;
        params.Provider = makeProvider(true, true);
        params.Params = [
            { Name: 'TargetAgentID', Type: 'Input', Value: AGENT_ID },
            { Name: 'ProblemKey', Type: 'Input', Value: 'citation-accuracy' },
            { Name: 'MaxCostUSD', Type: 'Input', Value: 0.07 },
        ];

        const action = new RunCanonHarnessRefinerAction();
        const res = await action.Run(params);

        expect(res.Success).toBe(true);
        expect(res.ResultCode).toBe('COST_CAP_REACHED');
        expect(runSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                TargetAgentID: AGENT_ID,
                ProblemKey: 'citation-accuracy',
                MaxCostUSD: 0.07,
                DryRun: false,
            }),
            ownerUser,
            params.Provider,
        );
        expect(params.Params.find((p) => p.Name === 'ProposalsRecorded')?.Value).toBe(1);
        expect(params.Params.find((p) => p.Name === 'PromptRunIDsJSON')?.Value).toBe(
            JSON.stringify(['run-ref-prop-1', 'run-ref-judge-1']),
        );
    });
});
