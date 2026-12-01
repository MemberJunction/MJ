import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ActionParam, RunActionParams } from '@memberjunction/actions-base';
import type { UserInfo } from '@memberjunction/core';
import {
    CanonGraphEngine,
    GraphEngine,
    SEMANTIC_TIER_ENDORSED,
    SEMANTIC_TIER_SCHEMA,
    UNAVAILABLE_ENDPOINT_MESSAGE,
    type GraphPath,
    type GraphPathRequestResult,
} from '@memberjunction/core-entities';
import { FindGraphPathAction } from '../custom/data/find-graph-path.action';

function makeUser(): UserInfo {
    return { ID: 'U1', Name: 'Test User', Email: 'u1@example.com', UserRoles: [] } as unknown as UserInfo;
}

function runParams(inputs: Record<string, unknown>): RunActionParams {
    const params: ActionParam[] = Object.entries(inputs).map(([Name, Value]) => ({
        Name,
        Value,
        Type: 'Input' as const,
    }));
    params.push(
        { Name: 'Path', Value: null, Type: 'Output' },
        { Name: 'Paths', Value: null, Type: 'Output' },
        { Name: 'PromptText', Value: null, Type: 'Output' },
        { Name: 'HopCount', Value: null, Type: 'Output' },
        { Name: 'MaxPathsUsed', Value: null, Type: 'Output' },
    );
    return {
        Action: { ID: 'A1', Name: 'Find Graph Path' } as RunActionParams['Action'],
        ContextUser: makeUser(),
        Params: params,
        Filters: [],
    };
}

describe('FindGraphPathAction weighted strategy, MaxPaths, node-limit, and endpoint handling (MJ #6956)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('rejects an unrecognized Strategy value with INVALID_PARAMETER', async () => {
        vi.spyOn(CanonGraphEngine.Instance, 'EnsureConfigured').mockResolvedValue();
        vi.spyOn(GraphEngine.Instance, 'GetGraphForUser').mockResolvedValue({ ID: 'G1', Name: 'MJ Schema', Status: 'Active' } as never);

        const action = new FindGraphPathAction();
        const res = await action.Run(
            runParams({
                GraphName: 'MJ Schema',
                From: { EntityName: 'MJ: Entities', RecordID: 'E1' },
                To: { EntityName: 'MJ: Entities', RecordID: 'E2' },
                Strategy: 'InvalidMode',
            }),
        );

        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('INVALID_PARAMETER');
    });

    it('rejects Strategy=HopFirst (explicit or default) combined with MaxPaths > 1 with INVALID_PARAMETER (Finding 280)', async () => {
        vi.spyOn(CanonGraphEngine.Instance, 'EnsureConfigured').mockResolvedValue();
        vi.spyOn(GraphEngine.Instance, 'GetGraphForUser').mockResolvedValue({ ID: 'G1', Name: 'MJ Schema', Status: 'Active' } as never);

        const action = new FindGraphPathAction();
        const explicitRes = await action.Run(
            runParams({
                GraphName: 'MJ Schema',
                From: { EntityName: 'MJ: Entities', RecordID: 'E1' },
                To: { EntityName: 'MJ: Entities', RecordID: 'E2' },
                Strategy: 'HopFirst',
                MaxPaths: 3,
            }),
        );
        expect(explicitRes.Success).toBe(false);
        expect(explicitRes.ResultCode).toBe('INVALID_PARAMETER');

        const defaultRes = await action.Run(
            runParams({
                GraphName: 'MJ Schema',
                From: { EntityName: 'MJ: Entities', RecordID: 'E1' },
                To: { EntityName: 'MJ: Entities', RecordID: 'E2' },
                MaxPaths: 2,
            }),
        );
        expect(defaultRes.Success).toBe(false);
        expect(defaultRes.ResultCode).toBe('INVALID_PARAMETER');
    });

    it('forwards Strategy=Weighted and clamped MaxPaths, returns MaxPathsUsed=5 and top-k Paths with multi-path PromptText (Finding 276)', async () => {
        vi.spyOn(CanonGraphEngine.Instance, 'EnsureConfigured').mockResolvedValue();
        vi.spyOn(GraphEngine.Instance, 'GetGraphForUser').mockResolvedValue({ ID: 'G1', Name: 'MJ Canon', Status: 'Active' } as never);

        const path1: GraphPath = {
            Found: true,
            Nodes: [
                { Key: 'e|1', EntityName: 'MJ: Entities', RecordID: '1', Label: 'Orders', Icon: null, Description: null },
                { Key: 'e|2', EntityName: 'MJ: Entities', RecordID: '2', Label: 'Customers', Icon: null, Description: null },
            ],
            Edges: [
                {
                    ID: 'edge-1',
                    GraphName: 'MJ Canon',
                    TypeName: 'Defines',
                    Source: { EntityName: 'MJ: Entities', RecordID: '1' },
                    Target: { EntityName: 'MJ: Entities', RecordID: '2' },
                    IsDirected: true,
                    Weight: 0.9,
                    Description: 'Endorsed',
                    Attributes: null,
                    Origin: 'Declared',
                    Status: 'Approved',
                    Confidence: 1,
                },
            ],
            PathWeight: 0.7,
            SemanticTier: SEMANTIC_TIER_ENDORSED,
            TotalCost: 0.35,
            PhysicalCost: 0,
        };
        const path2: GraphPath = {
            ...path1,
            Edges: [{ ...path1.Edges[0], ID: 'edge-2', TypeName: 'References', Origin: 'Derived', Weight: 0.6 }],
            SemanticTier: SEMANTIC_TIER_SCHEMA,
            TotalCost: 0.9,
            PhysicalCost: 0.2,
        };

        const spy = vi.spyOn(CanonGraphEngine.Instance, 'FindPathAcrossGraphs').mockResolvedValue({
            Status: 'Found',
            GraphName: 'MJ Canon',
            Path: path1,
            AlternativePaths: [path2],
            Candidates: [],
        } as GraphPathRequestResult);
        vi.spyOn(GraphEngine.Instance, 'DescribePathsForPrompt').mockReturnValue('### Top 2 Graph Paths');

        const action = new FindGraphPathAction();
        const params = runParams({
            GraphName: 'MJ Canon',
            From: { EntityName: 'MJ: Entities', RecordID: '1' },
            To: { EntityName: 'MJ: Entities', RecordID: '2' },
            Strategy: 'Weighted',
            MaxPaths: 99,
        });
        const res = await action.Run(params);

        expect(res.Success).toBe(true);
        expect(res.ResultCode).toBe('SUCCESS');
        expect(spy).toHaveBeenCalledWith(
            ['MJ Canon'],
            { EntityName: 'MJ: Entities', RecordID: '1' },
            { EntityName: 'MJ: Entities', RecordID: '2' },
            expect.objectContaining({ Strategy: 'Weighted', MaxPaths: 5 }),
            expect.anything(),
            undefined,
        );
        const pathsOut = params.Params.find((p) => p.Name === 'Paths')?.Value as GraphPath[] | undefined;
        const promptOut = params.Params.find((p) => p.Name === 'PromptText')?.Value;
        const maxPathsUsedOut = params.Params.find((p) => p.Name === 'MaxPathsUsed')?.Value;
        expect(pathsOut).toHaveLength(2);
        expect(promptOut).toBe('### Top 2 Graph Paths');
        expect(maxPathsUsedOut).toBe(5);
    });

    it('returns NODE_LIMIT_REACHED and notes truncation in PromptText when Weighted search hits node budget (Finding 273)', async () => {
        vi.spyOn(CanonGraphEngine.Instance, 'EnsureConfigured').mockResolvedValue();
        vi.spyOn(GraphEngine.Instance, 'GetGraphForUser').mockResolvedValue({ ID: 'G1', Name: 'MJ Schema', Status: 'Active' } as never);

        const truncatedPath: GraphPath = {
            Found: true,
            Nodes: [
                { Key: 'e|1', EntityName: 'MJ: Entities', RecordID: '1', Label: 'Orders', Icon: null, Description: null },
                { Key: 'e|2', EntityName: 'MJ: Entities', RecordID: '2', Label: 'Customers', Icon: null, Description: null },
            ],
            Edges: [],
            PathWeight: 0.5,
            LimitReached: true,
            Message: 'Search stopped at the 10-node limit; the returned path may not be optimal.',
        };
        vi.spyOn(CanonGraphEngine.Instance, 'FindPathAcrossGraphs').mockResolvedValue({
            Status: 'Found',
            GraphName: 'MJ Schema',
            Path: truncatedPath,
            LimitReached: true,
            AlternativePaths: [],
            Candidates: [],
        });
        vi.spyOn(GraphEngine.Instance, 'DescribePathForPrompt').mockReturnValue('### Graph Path');

        const action = new FindGraphPathAction();
        const params = runParams({
            GraphName: 'MJ Schema',
            From: { EntityName: 'MJ: Entities', RecordID: '1' },
            To: { EntityName: 'MJ: Entities', RecordID: '2' },
            Strategy: 'Weighted',
            MaxNodes: 10,
        });
        const res = await action.Run(params);

        expect(res.Success).toBe(true);
        expect(res.ResultCode).toBe('NODE_LIMIT_REACHED');
        const promptOut = String(params.Params.find((p) => p.Name === 'PromptText')?.Value ?? '');
        expect(promptOut).toContain('10-node limit');
        expect(promptOut).toContain('may not be optimal');
    });

    it('keeps ResultCode=SUCCESS with truncation note when HopFirst finds a path at MaxNodes, and returns NODE_LIMIT_REACHED when no path is found (Finding 317)', async () => {
        vi.spyOn(CanonGraphEngine.Instance, 'EnsureConfigured').mockResolvedValue();
        vi.spyOn(GraphEngine.Instance, 'GetGraphForUser').mockResolvedValue({ ID: 'G1', Name: 'MJ Schema', Status: 'Active' } as never);
        vi.spyOn(GraphEngine.Instance, 'DescribePathForPrompt').mockReturnValue('### Graph Path');

        const foundAtLimit: GraphPath = {
            Found: true,
            Nodes: [
                { Key: 'e|1', EntityName: 'MJ: Entities', RecordID: '1', Label: 'Orders', Icon: null, Description: null },
                { Key: 'e|2', EntityName: 'MJ: Entities', RecordID: '2', Label: 'Customers', Icon: null, Description: null },
            ],
            Edges: [],
            PathWeight: 0.6,
            LimitReached: true,
        };
        vi.spyOn(CanonGraphEngine.Instance, 'FindPathAcrossGraphs').mockResolvedValueOnce({
            Status: 'Found',
            GraphName: 'MJ Schema',
            Path: foundAtLimit,
            LimitReached: true,
            Candidates: [],
        });

        const action = new FindGraphPathAction();
        const foundParams = runParams({
            GraphName: 'MJ Schema',
            From: { EntityName: 'MJ: Entities', RecordID: '1' },
            To: { EntityName: 'MJ: Entities', RecordID: '2' },
            MaxNodes: 10,
        });
        const foundRes = await action.Run(foundParams);
        expect(foundRes.Success).toBe(true);
        expect(foundRes.ResultCode).toBe('SUCCESS');
        expect(String(foundParams.Params.find((p) => p.Name === 'PromptText')?.Value ?? '')).toContain('10-node limit');

        vi.spyOn(CanonGraphEngine.Instance, 'FindPathAcrossGraphs').mockResolvedValueOnce({
            Status: 'NodeLimitReached',
            GraphName: 'MJ Schema',
            Path: { Found: false, Nodes: [], Edges: [], PathWeight: 0, LimitReached: true },
            LimitReached: true,
            Candidates: [],
        });
        const missParams = runParams({
            GraphName: 'MJ Schema',
            From: { EntityName: 'MJ: Entities', RecordID: '1' },
            To: { EntityName: 'MJ: Entities', RecordID: '2' },
            MaxNodes: 10,
        });
        const missRes = await action.Run(missParams);
        expect(missRes.Success).toBe(true);
        expect(missRes.ResultCode).toBe('NODE_LIMIT_REACHED');
    });

    it('returns ENDPOINT_UNAVAILABLE with the unified message when start or end is inactive or unreadable (Finding 277)', async () => {
        vi.spyOn(CanonGraphEngine.Instance, 'EnsureConfigured').mockResolvedValue();
        vi.spyOn(GraphEngine.Instance, 'GetGraphForUser').mockResolvedValue({ ID: 'G1', Name: 'MJ Schema', Status: 'Active' } as never);

        vi.spyOn(CanonGraphEngine.Instance, 'FindPathAcrossGraphs').mockResolvedValue({
            Status: 'EndpointUnavailable',
            GraphName: 'MJ Schema',
            Path: { Found: false, Nodes: [], Edges: [], PathWeight: 0, EndpointUnavailable: true, Message: UNAVAILABLE_ENDPOINT_MESSAGE },
            Candidates: [],
        });

        const action = new FindGraphPathAction();
        const params = runParams({
            GraphName: 'MJ Schema',
            From: { EntityName: 'MJ: Entities', RecordID: '1' },
            To: { EntityName: 'MJ: Entities', RecordID: '2' },
            Strategy: 'Weighted',
        });
        const res = await action.Run(params);

        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('ENDPOINT_UNAVAILABLE');
        expect(res.Message).toBe(UNAVAILABLE_ENDPOINT_MESSAGE);
        expect(params.Params.find((p) => p.Name === 'PromptText')?.Value).toBe(UNAVAILABLE_ENDPOINT_MESSAGE);
    });
});
