import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ActionParam, RunActionParams } from '@memberjunction/actions-base';
import type { UserInfo } from '@memberjunction/core';
import {
    CanonGraphEngine,
    GraphEngine,
    SEMANTIC_TIER_ENDORSED,
    SEMANTIC_TIER_SCHEMA,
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
    );
    return {
        Action: { ID: 'A1', Name: 'Find Graph Path' } as RunActionParams['Action'],
        ContextUser: makeUser(),
        Params: params,
        Filters: [],
    };
}

describe('FindGraphPathAction weighted strategy and MaxPaths (MJ #6956)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('rejects an unrecognized Strategy value with INVALID_PARAMETER', async () => {
        vi.spyOn(CanonGraphEngine.Instance, 'EnsureConfigured').mockResolvedValue();
        vi.spyOn(GraphEngine.Instance, 'GetGraph').mockReturnValue({ ID: 'G1', Name: 'MJ Schema', Status: 'Active' } as never);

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

    it('forwards Strategy=Weighted and clamped MaxPaths and returns top-k Paths with multi-path PromptText', async () => {
        vi.spyOn(CanonGraphEngine.Instance, 'EnsureConfigured').mockResolvedValue();
        vi.spyOn(GraphEngine.Instance, 'GetGraph').mockReturnValue({ ID: 'G1', Name: 'MJ Schema', Status: 'Active' } as never);

        const path1: GraphPath = {
            Found: true,
            Nodes: [
                { Key: 'e|1', EntityName: 'MJ: Entities', RecordID: '1', Label: 'Orders', Icon: null, Description: null },
                { Key: 'e|2', EntityName: 'MJ: Entities', RecordID: '2', Label: 'Customers', Icon: null, Description: null },
            ],
            Edges: [
                {
                    ID: 'edge-1',
                    GraphName: 'MJ Schema',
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
            GraphName: 'MJ Schema',
            Path: path1,
            AlternativePaths: [path2],
            Candidates: [],
        } as GraphPathRequestResult);
        vi.spyOn(GraphEngine.Instance, 'DescribePathsForPrompt').mockReturnValue('### Top 2 Graph Paths');

        const action = new FindGraphPathAction();
        const params = runParams({
            GraphName: 'MJ Schema',
            From: { EntityName: 'MJ: Entities', RecordID: '1' },
            To: { EntityName: 'MJ: Entities', RecordID: '2' },
            Strategy: 'Weighted',
            MaxPaths: 99,
        });
        const res = await action.Run(params);

        expect(res.Success).toBe(true);
        expect(res.ResultCode).toBe('SUCCESS');
        expect(spy).toHaveBeenCalledWith(
            ['MJ Schema'],
            { EntityName: 'MJ: Entities', RecordID: '1' },
            { EntityName: 'MJ: Entities', RecordID: '2' },
            expect.objectContaining({ Strategy: 'Weighted', MaxPaths: 5 }),
            expect.anything(),
            undefined,
        );
        const pathsOut = params.Params.find((p) => p.Name === 'Paths')?.Value as GraphPath[] | undefined;
        const promptOut = params.Params.find((p) => p.Name === 'PromptText')?.Value;
        expect(pathsOut).toHaveLength(2);
        expect(promptOut).toBe('### Top 2 Graph Paths');
    });
});
