import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { RunActionParams } from '@memberjunction/actions-base';
import { AIEngine } from '@memberjunction/aiengine';
import { CanonGraphEngine, GraphEngine, type MJGraphEntity } from '@memberjunction/core-entities';
import * as contentPipeline from '@memberjunction/content-pipeline';
import { SweepCanonContradictionsAction } from '../generic/sweep-canon-contradictions.action.js';

const GRAPH_A_ID = 'AA000000-0000-4000-8000-000000000101';
const GRAPH_B_ID = 'AA000000-0000-4000-8000-000000000102';
const STRONG_CONFIG_ID = 'AA000000-0000-4000-8000-000000000201';

const mockUser = {
    ID: 'AA000000-0000-4000-8000-0000000000AA',
    Name: 'Steward',
    Email: 'steward@example.org',
    UserRoles: [],
} as UserInfo;

const mockProvider = {} as IMetadataProvider;

function makeGraph(id: string, name: string, graphType: string, status: string = 'Active'): MJGraphEntity {
    return { ID: id, Name: name, GraphType: graphType, Status: status } as unknown as MJGraphEntity;
}

function makeSweepResult(graphID: string, judged: number, found: number, costUSD: number): contentPipeline.CanonContradictionSweepResult {
    return {
        GraphID: graphID,
        SettingsUsed: { TopK: 8, MinSimilarity: 0.4, OverfetchFactor: 2, MaxCostUSD: 2 },
        ApprovedConceptCount: 4,
        CandidatePairsConsidered: judged,
        CandidatePairsEvaluated: judged,
        AllPairsCount: 6,
        HitsDroppedBySimilarityFloor: 0,
        SkippedExistingPairs: 0,
        SkippedRejectedUnchangedPairs: 0,
        SkippedNonOverlappingEffectiveDatePairs: 0,
        ContradictionsFound: found,
        Matches: [],
        MalformedReplyCount: 0,
        MalformedPairs: [],
        TotalCostUSD: costUSD,
        StopReason: 'Completed',
        StoppedByCostCap: false,
        StoppedByUnknownCost: false,
        RunAuditLogID: null,
    };
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe('SweepCanonContradictionsAction (Finding 586)', () => {
    it('returns MISSING_PARAMETER when ContextUser is absent', async () => {
        const action = new SweepCanonContradictionsAction();
        const res = await action.Run({ Params: [], Filters: [] } as unknown as RunActionParams);
        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('MISSING_PARAMETER');
    });

    it('sweeps only active Canon graphs the caller holds Use permission on and sets output params', async () => {
        const canonAllowed = makeGraph(GRAPH_A_ID, 'Org Canon', 'Canon', 'Active');
        const canonDenied = makeGraph(GRAPH_B_ID, 'Restricted Canon', 'Canon', 'Active');
        const customGraph = makeGraph('AA000000-0000-4000-8000-000000000103', 'Custom Graph', 'Custom', 'Active');

        vi.spyOn(CanonGraphEngine.Instance, 'EnsureConfigured').mockResolvedValue(undefined);
        vi.spyOn(GraphEngine.Instance, 'Graphs', 'get').mockReturnValue([canonAllowed, canonDenied, customGraph]);
        vi.spyOn(GraphEngine.Instance, 'CanUserUseGraph').mockImplementation(async (_u, gid) => gid === GRAPH_A_ID);
        vi.spyOn(AIEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(AIEngine.Instance, 'Configurations', 'get').mockReturnValue([
            { ID: STRONG_CONFIG_ID, Name: 'Canon Extraction Strong' } as unknown as (typeof AIEngine.Instance.Configurations)[number],
        ]);
        const sweepSpy = vi.spyOn(contentPipeline, 'RunCanonContradictionSweep').mockResolvedValue(
            makeSweepResult(GRAPH_A_ID, 3, 1, 0.0125),
        );

        const params: RunActionParams = {
            Action: {} as RunActionParams['Action'],
            ContextUser: mockUser,
            Provider: mockProvider,
            Filters: [],
            Params: [],
        };
        const action = new SweepCanonContradictionsAction();
        const res = await action.Run(params);

        expect(res.Success).toBe(true);
        expect(res.ResultCode).toBe('SUCCESS');
        expect(sweepSpy).toHaveBeenCalledTimes(1);
        expect(sweepSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                GraphID: GRAPH_A_ID,
                AIConfigurationID: STRONG_CONFIG_ID,
                ContextUser: mockUser,
                Provider: mockProvider,
            }),
        );
        expect(params.Params.find((p) => p.Name === 'GraphsSweptCount')?.Value).toBe(1);
        expect(params.Params.find((p) => p.Name === 'CandidatePairsJudged')?.Value).toBe(3);
        expect(params.Params.find((p) => p.Name === 'ContradictionsFound')?.Value).toBe(1);
        expect(params.Params.find((p) => p.Name === 'TotalCostUSD')?.Value).toBe(0.0125);
    });

    it('returns GRAPH_NOT_FOUND without leaking existence when a named graph is denied or missing (A36)', async () => {
        vi.spyOn(CanonGraphEngine.Instance, 'EnsureConfigured').mockResolvedValue(undefined);
        const getGraphSpy = vi.spyOn(GraphEngine.Instance, 'GetGraphForUser').mockResolvedValue(undefined);

        const action = new SweepCanonContradictionsAction();
        const res = await action.Run({
            Action: {} as RunActionParams['Action'],
            ContextUser: mockUser,
            Provider: mockProvider,
            Filters: [],
            Params: [{ Name: 'GraphName', Type: 'Input', Value: 'Restricted Canon' }],
        });

        expect(getGraphSpy).toHaveBeenCalledWith('Restricted Canon', mockUser, undefined, mockProvider, 'Execute');
        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('GRAPH_NOT_FOUND');
    });

    it('returns INVALID_CONFIGURATION when an explicit AIConfigurationName does not exist, and PARTIAL_FAILURE on unknown cost / malformed replies', async () => {
        const canonAllowed = makeGraph(GRAPH_A_ID, 'Org Canon', 'Canon', 'Active');
        vi.spyOn(CanonGraphEngine.Instance, 'EnsureConfigured').mockResolvedValue(undefined);
        vi.spyOn(GraphEngine.Instance, 'GetGraphForUser').mockResolvedValue(canonAllowed);
        vi.spyOn(AIEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(AIEngine.Instance, 'Configurations', 'get').mockReturnValue([]);

        const action = new SweepCanonContradictionsAction();
        const badCfg = await action.Run({
            Action: {} as RunActionParams['Action'],
            ContextUser: mockUser,
            Provider: mockProvider,
            Filters: [],
            Params: [
                { Name: 'GraphName', Type: 'Input', Value: 'Org Canon' },
                { Name: 'AIConfigurationName', Type: 'Input', Value: 'Does Not Exist' },
            ],
        });
        expect(badCfg.Success).toBe(false);
        expect(badCfg.ResultCode).toBe('INVALID_CONFIGURATION');

        vi.spyOn(contentPipeline, 'RunCanonContradictionSweep').mockResolvedValue({
            ...makeSweepResult(GRAPH_A_ID, 2, 0, 0.004),
            MalformedReplyCount: 1,
            StoppedByUnknownCost: true,
            StopReason: 'UnknownCost',
        });
        const partial = await action.Run({
            Action: {} as RunActionParams['Action'],
            ContextUser: mockUser,
            Provider: mockProvider,
            Filters: [],
            Params: [{ Name: 'GraphName', Type: 'Input', Value: 'Org Canon' }],
        });
        expect(partial.Success).toBe(false);
        expect(partial.ResultCode).toBe('PARTIAL_FAILURE');
    });
});
