import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { RunActionParams } from '@memberjunction/actions-base';
import { AIEngine } from '@memberjunction/aiengine';
import { CanonGraphEngine, GraphEngine, type MJGraphEntity } from '@memberjunction/core-entities';
import * as contentPipeline from '@memberjunction/content-pipeline';
import { SweepCanonContradictionsAction, type SweepCanonContradictionsActionResult } from '../generic/sweep-canon-contradictions.action.js';

const { reserve, complete, release } = vi.hoisted(() => {
    const complete = vi.fn();
    const release = vi.fn();
    return { complete, release, reserve: vi.fn(async () => ({ Complete: complete, Release: release })) };
});
vi.mock('@memberjunction/ai-agents', async importOriginal => ({
    ...await importOriginal<typeof import('@memberjunction/ai-agents')>(),
    GetPromptUsagePolicy: () => ({ Reserve: reserve }),
}));

const GRAPH_A_ID = 'AA000000-0000-4000-8000-000000000101';
const GRAPH_B_ID = 'AA000000-0000-4000-8000-000000000102';
const STRONG_CONFIG_ID = 'AA000000-0000-4000-8000-000000000201';

const mockUser = {
    ID: 'AA000000-0000-4000-8000-0000000000AA',
    Name: 'Steward',
    IsOwner: true,
    Email: 'steward@example.org',
    UserRoles: [],
} as UserInfo;

const mockProvider = {
    EntityByName: () => undefined,
} as unknown as IMetadataProvider;

function makeGraph(id: string, name: string, graphType: string, status: string = 'Active'): MJGraphEntity {
    return { ID: id, Name: name, GraphType: graphType, Status: status } as unknown as MJGraphEntity;
}

function makeSweepResult(graphID: string, judged: number, found: number, costUSD: number): contentPipeline.CanonContradictionSweepResult {
    return {
        GraphID: graphID,
        SettingsUsed: {
            TopK: 8,
            MinSimilarity: 0.4,
            OverfetchFactor: 2,
            MaxCostUSD: 2,
            SettingSources: { TopK: 'default', MinSimilarity: 'default', OverfetchFactor: 'default', MaxCostUSD: 'default' },
        },
        ApprovedConceptCount: 4,
        CandidatePairsConsidered: judged,
        CandidatePairsEvaluated: judged,
        EvaluatedPairKeys: [],
        AllPairsCount: 6,
        HitsDroppedBySimilarityFloor: 0,
        SkippedExistingPairs: 0,
        SkippedExistingPairKeys: [],
        SkippedRejectedUnchangedPairs: 0,
        SkippedUnchangedVerdictPairs: 0,
        SkippedUnchangedVerdictPairKeys: [],
        SkippedNonOverlappingEffectiveDatePairs: 0,
        SkippedConceptStatusChangedCount: 0,
        NewVerdictsPersistedCount: judged,
        UpdatedVerdictsCount: 0,
        TotalOverlappingNeighborPairs: judged,
        CoveredNeighborPairsCount: judged,
        CoveredNeighborPairKeys: [],
        UncoveredNeighborPairsCount: 0,
        NeighborPairCoverageRatio: 1,
        ContradictionsFound: found,
        Matches: [],
        MalformedReplyCount: 0,
        MalformedPairs: [],
        FailedPairCount: 0,
        FailedPairs: [],
        TotalCostUSD: costUSD,
        StopReason: 'Completed',
        StoppedByCostCap: false,
        StoppedByUnknownCost: false,
        StoppingDiagnostic: null,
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
        const res = (await action.Run(params)) as SweepCanonContradictionsActionResult;

        expect(res.Success).toBe(true);
        expect(res.ResultCode).toBe('SUCCESS');
        expect(res.CoveredNeighborPairsCount).toBe(3);
        expect(res.TotalOverlappingNeighborPairs).toBe(3);
        expect(res.NeighborPairCoverageRatio).toBe(1);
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

    it('Findings 1211, 1212, 1213, 1217: refuses non-Canon named graph, isolates failing graphs, enforces run-level MaxTotalCostUSD, and returns PARTIAL_FAILURE on CostCap', async () => {
        const customNamed = makeGraph(GRAPH_A_ID, 'Custom Graph', 'Custom', 'Active');
        vi.spyOn(CanonGraphEngine.Instance, 'EnsureConfigured').mockResolvedValue(undefined);
        vi.spyOn(GraphEngine.Instance, 'GetGraphForUser').mockResolvedValueOnce(customNamed);
        const action = new SweepCanonContradictionsAction();
        const nonCanonRes = await action.Run({
            Action: {} as RunActionParams['Action'],
            ContextUser: mockUser,
            Provider: mockProvider,
            Filters: [],
            Params: [{ Name: 'GraphName', Type: 'Input', Value: 'Custom Graph' }],
        });
        expect(nonCanonRes.Success).toBe(false);
        expect(nonCanonRes.ResultCode).toBe('GRAPH_NOT_FOUND');

        // 1211: Graph A throws, Graph B still runs!
        const canonA = makeGraph(GRAPH_A_ID, 'Canon A', 'Canon', 'Active');
        const canonB = makeGraph(GRAPH_B_ID, 'Canon B', 'Canon', 'Active');
        vi.spyOn(GraphEngine.Instance, 'Graphs', 'get').mockReturnValue([canonA, canonB]);
        vi.spyOn(GraphEngine.Instance, 'CanUserUseGraph').mockResolvedValue(true);
        vi.spyOn(AIEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(AIEngine.Instance, 'Configurations', 'get').mockReturnValue([]);
        vi.spyOn(contentPipeline, 'ResolveCanonContradictionSweepSettings').mockResolvedValue({
            TopK: 8, MinSimilarity: 0.4, OverfetchFactor: 2, MaxCostUSD: 2,
            SettingSources: { TopK: 'default', MinSimilarity: 'default', OverfetchFactor: 'default', MaxCostUSD: 'default' },
        });
        vi.spyOn(contentPipeline, 'ResolveCanonContradictionSweepRunMaxTotalCostUSD').mockResolvedValue({
            MaxTotalCostUSD: 5, Source: 'default',
        });
        vi.spyOn(contentPipeline, 'RunCanonContradictionSweep')
            .mockRejectedValueOnce(new Error('Graph A vector outage'))
            .mockResolvedValueOnce(makeSweepResult(GRAPH_B_ID, 4, 1, 0.05));

        const multiRes = await action.Run({
            Action: {} as RunActionParams['Action'],
            ContextUser: mockUser,
            Provider: mockProvider,
            Filters: [],
            Params: [],
        }) as contentPipeline.CanonContradictionSweepResult & { FailedGraphCount?: number; GraphsSweptCount?: number; Success: boolean; ResultCode: string };
        expect(multiRes.Success).toBe(false);
        expect(multiRes.ResultCode).toBe('PARTIAL_FAILURE');
        expect(multiRes.GraphsSweptCount).toBe(1);
        expect(multiRes.FailedGraphCount).toBe(1);

        // 1212 & 1213: CostCap on Graph A + run-level cap stops Graph B and returns PARTIAL_FAILURE
        vi.spyOn(contentPipeline, 'ResolveCanonContradictionSweepRunMaxTotalCostUSD').mockResolvedValue({
            MaxTotalCostUSD: 1.0, Source: 'override',
        });
        const sweepCapSpy = vi.spyOn(contentPipeline, 'RunCanonContradictionSweep').mockClear().mockResolvedValue({
            ...makeSweepResult(GRAPH_A_ID, 2, 0, 1.0),
            StopReason: 'CostCap',
            StoppedByCostCap: true,
        });
        const capRes = await action.Run({
            Action: {} as RunActionParams['Action'],
            ContextUser: mockUser,
            Provider: mockProvider,
            Filters: [],
            Params: [{ Name: 'MaxTotalCostUSD', Type: 'Input', Value: 1.0 }],
        }) as { Success: boolean; ResultCode: string; StoppedByRunCostCap?: boolean; StoppedByCostCapCount?: number };
        expect(sweepCapSpy).toHaveBeenCalledTimes(1);
        expect(capRes.Success).toBe(false);
        expect(capRes.ResultCode).toBe('PARTIAL_FAILURE');
        expect(capRes.StoppedByRunCostCap).toBe(true);
        expect(capRes.StoppedByCostCapCount).toBe(1);
    });
});

it('ignores non-owner configuration and budget overrides and reserves before sweeping', async () => {
    vi.spyOn(CanonGraphEngine.Instance, 'EnsureConfigured').mockResolvedValue(undefined);
    vi.spyOn(GraphEngine.Instance, 'GetGraphForUser').mockResolvedValue(makeGraph(GRAPH_A_ID, 'Example', 'Canon', 'Active'));
    vi.spyOn(AIEngine.Instance, 'Config').mockResolvedValue(undefined);
    vi.spyOn(AIEngine.Instance, 'Configurations', 'get').mockReturnValue([{ ID: 'cfg-override', Name: 'override' }] as never);
    const budget = vi.spyOn(contentPipeline, 'ResolveCanonContradictionSweepRunMaxTotalCostUSD')
        .mockResolvedValue({ MaxTotalCostUSD: 20, Source: 'default' });
    const sweep = vi.spyOn(contentPipeline, 'RunCanonContradictionSweep').mockResolvedValue(makeSweepResult(GRAPH_A_ID, 1, 0, 0.01));
    reserve.mockClear();
    const result = await new SweepCanonContradictionsAction().Run({
        Action: {} as RunActionParams['Action'], ContextUser: { ...mockUser, IsOwner: false } as UserInfo,
        Provider: mockProvider, Filters: [],
        Params: [
            { Name: 'GraphName', Type: 'Input', Value: 'Example' },
            { Name: 'AIConfigurationName', Type: 'Input', Value: 'override' },
            { Name: 'MaxTotalCostUSD', Type: 'Input', Value: 100 },
        ],
    }) as SweepCanonContradictionsActionResult;
    expect(budget.mock.calls[0][0]).toBeUndefined();
    expect(result.RunMaxTotalCostUSD).toBe(5);
    expect(reserve.mock.invocationCallOrder[0]).toBeLessThan(sweep.mock.invocationCallOrder[0]);
});
