/**
 * @fileoverview Unit tests for Wave 6 learning actions in `@memberjunction/actions-content-autotag`:
 * - `BuildCanonConceptProfilesAction`
 * - `ProposeCanonUsageMeasuresAction`
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { RunActionParams } from '@memberjunction/actions-base';
import { CanonGraphEngine, GraphEngine, type MJGraphEntity } from '@memberjunction/core-entities';
import {
    CanonConceptProfileBuilder,
    CanonUsageMeasuresProposer,
} from '@memberjunction/content-pipeline';
import { BuildCanonConceptProfilesAction } from '../generic/build-canon-concept-profiles.action.js';
import { ProposeCanonUsageMeasuresAction } from '../generic/propose-canon-usage-measures.action.js';

const { reserve, complete, release } = vi.hoisted(() => {
    const complete = vi.fn();
    const release = vi.fn();
    return { complete, release, reserve: vi.fn(async () => ({ Complete: complete, Release: release })) };
});
vi.mock('@memberjunction/ai-agents', async importOriginal => ({
    ...await importOriginal<typeof import('@memberjunction/ai-agents')>(),
    GetPromptUsagePolicy: () => ({ Reserve: reserve }),
}));

const GRAPH_A_ID = 'AA000000-0000-4000-8000-000000000601';
const GRAPH_B_ID = 'AA000000-0000-4000-8000-000000000602';

const mockUser = {
    ID: 'AA000000-0000-4000-8000-0000000000AA',
    Name: 'Steward',
    Email: 'steward@example.org',
    UserRoles: [],
} as UserInfo;

const mockProvider = {} as IMetadataProvider;

function makeGraph(id: string, name: string, graphType: string = 'Canon', status: string = 'Active'): MJGraphEntity {
    return { ID: id, Name: name, GraphType: graphType, Status: status } as unknown as MJGraphEntity;
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe('BuildCanonConceptProfilesAction', () => {
    it('returns MISSING_PARAMETER when ContextUser is absent', async () => {
        const action = new BuildCanonConceptProfilesAction();
        const res = await action.Run({ Params: [], Filters: [] } as unknown as RunActionParams);
        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('MISSING_PARAMETER');
    });

    it('returns ACCESS_DENIED when caller lacks Use permission on all active Canon graphs', async () => {
        vi.spyOn(CanonGraphEngine.Instance, 'EnsureConfigured').mockResolvedValue(undefined);
        vi.spyOn(GraphEngine.Instance, 'Graphs', 'get').mockReturnValue([makeGraph(GRAPH_A_ID, 'Org Canon')]);
        vi.spyOn(GraphEngine.Instance, 'CanUserUseGraph').mockResolvedValue(false);
        const buildSpy = vi.spyOn(CanonConceptProfileBuilder.prototype, 'BuildProfiles');

        const action = new BuildCanonConceptProfilesAction();
        const res = await action.Run({
            Action: {} as RunActionParams['Action'],
            ContextUser: mockUser,
            Provider: mockProvider,
            Filters: [],
            Params: [],
        });

        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('ACCESS_DENIED');
        expect(buildSpy).not.toHaveBeenCalled();
    });

    it('processes only Use-authorized Canon graphs and populates prompt run & cost outputs', async () => {
        vi.spyOn(CanonGraphEngine.Instance, 'EnsureConfigured').mockResolvedValue(undefined);
        vi.spyOn(GraphEngine.Instance, 'Graphs', 'get').mockReturnValue([
            makeGraph(GRAPH_A_ID, 'Allowed Canon'),
            makeGraph(GRAPH_B_ID, 'Denied Canon'),
        ]);
        vi.spyOn(GraphEngine.Instance, 'CanUserUseGraph').mockImplementation(async (_u, gid) => gid === GRAPH_A_ID);
        const buildSpy = vi.spyOn(CanonConceptProfileBuilder.prototype, 'BuildProfiles').mockResolvedValue({
            GraphID: GRAPH_A_ID,
            EvaluatedConcepts: 2,
            CreatedProposals: 1,
            SkippedDuplicates: 1,
            SkippedNoGroundedFacts: 0,
            TotalCostUSD: 0.0042,
            HasUnknownCost: false,
            PromptRunIDs: ['run-prof-1'],
            Outcomes: [],
        });

        const params: RunActionParams = {
            Action: {} as RunActionParams['Action'],
            ContextUser: mockUser,
            Provider: mockProvider,
            Filters: [],
            Params: [
                { Name: 'MaxConcepts', Type: 'Input', Value: 500 },
                { Name: 'MaxFactsPerConcept', Type: 'Input', Value: 500 },
                { Name: 'ModelID', Type: 'Input', Value: 'override' },
                { Name: 'AIConfigurationName', Type: 'Input', Value: 'override' },
            ],
        };
        const action = new BuildCanonConceptProfilesAction();
        const res = await action.Run(params);

        expect(res.Success).toBe(true);
        expect(res.ResultCode).toBe('SUCCESS');
        expect(buildSpy).toHaveBeenCalledTimes(1);
        expect(reserve).toHaveBeenCalledWith(expect.objectContaining({ User: mockUser, Units: 100 }));
        expect(complete).toHaveBeenCalledWith(expect.objectContaining({ CostUsd: 0.0042 }));
        expect(release).not.toHaveBeenCalled();
        expect(buildSpy).toHaveBeenCalledWith(
            expect.objectContaining({ GraphID: GRAPH_A_ID, MaxConcepts: 100, MaxFactsPerConcept: 50, ModelID: null, AIConfigurationID: null, DryRun: false }),
            mockUser,
            mockProvider,
        );
        expect(params.Params.find((p) => p.Name === 'CreatedProposals')?.Value).toBe(1);
        expect(params.Params.find((p) => p.Name === 'TotalCostUSD')?.Value).toBe(0.0042);
        expect(params.Params.find((p) => p.Name === 'PromptRunIDsJSON')?.Value).toBe(JSON.stringify(['run-prof-1']));
    });
});

describe('ProposeCanonUsageMeasuresAction', () => {
    it('returns GRAPH_NOT_FOUND when named graph is missing or caller lacks Use permission', async () => {
        vi.spyOn(CanonGraphEngine.Instance, 'EnsureConfigured').mockResolvedValue(undefined);
        vi.spyOn(GraphEngine.Instance, 'GetGraphForUser').mockResolvedValue(undefined);
        const propSpy = vi.spyOn(CanonUsageMeasuresProposer.prototype, 'ProposeMeasuresEdges');

        const action = new ProposeCanonUsageMeasuresAction();
        const res = await action.Run({
            Action: {} as RunActionParams['Action'],
            ContextUser: mockUser,
            Provider: mockProvider,
            Filters: [],
            Params: [{ Name: 'GraphName', Type: 'Input', Value: 'Restricted Graph' }],
        });

        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('GRAPH_NOT_FOUND');
        expect(propSpy).not.toHaveBeenCalled();
    });

    it('invokes CanonUsageMeasuresProposer with IncludeAuditLogRuns=true by default and emits output params', async () => {
        vi.spyOn(CanonGraphEngine.Instance, 'EnsureConfigured').mockResolvedValue(undefined);
        vi.spyOn(GraphEngine.Instance, 'GetGraphForUser').mockResolvedValue(makeGraph(GRAPH_A_ID, 'Org Canon'));
        const propSpy = vi.spyOn(CanonUsageMeasuresProposer.prototype, 'ProposeMeasuresEdges').mockResolvedValue({
            GraphID: GRAPH_A_ID,
            EvaluatedPairs: 3,
            CreatedProposals: 2,
            SkippedExistingEdges: 1,
            SkippedExistingProposals: 0,
            Outcomes: [],
        });

        const params: RunActionParams = {
            Action: {} as RunActionParams['Action'],
            ContextUser: mockUser,
            Provider: mockProvider,
            Filters: [],
            Params: [
                { Name: 'GraphName', Type: 'Input', Value: 'Org Canon' },
                { Name: 'MinRunCount', Type: 'Input', Value: 3 },
                { Name: 'LookbackDays', Type: 'Input', Value: 365 },
            ],
        };
        const action = new ProposeCanonUsageMeasuresAction();
        const res = await action.Run(params);

        expect(res.Success).toBe(true);
        expect(res.ResultCode).toBe('SUCCESS');
        expect(propSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                GraphID: GRAPH_A_ID,
                MinRunCount: 3,
                LookbackDays: 90,
                IncludeAuditLogRuns: true,
                IncludeApprovedQueries: true,
                DryRun: false,
            }),
            mockUser,
            mockProvider,
        );
        expect(params.Params.find((p) => p.Name === 'CreatedProposals')?.Value).toBe(2);
        expect(params.Params.find((p) => p.Name === 'SkippedExistingEdges')?.Value).toBe(1);
    });
});

it.each([BuildCanonConceptProfilesAction, ProposeCanonUsageMeasuresAction])('requires execution permission even for a preview', async Action => {
    vi.spyOn(CanonGraphEngine.Instance, 'EnsureConfigured').mockResolvedValue(undefined);
    const lookup = vi.spyOn(GraphEngine.Instance, 'GetGraphForUser').mockResolvedValue(null);
    const result = await new Action().Run({
        Action: {} as RunActionParams['Action'], ContextUser: mockUser, Provider: mockProvider, Filters: [],
        Params: [{ Name: 'GraphName', Type: 'Input', Value: 'Example' }, { Name: 'DryRun', Type: 'Input', Value: true }],
    });
    expect(result.Success).toBe(false);
    expect(lookup).toHaveBeenCalledWith('Example', mockUser, undefined, mockProvider, 'Execute');
});

it.each([BuildCanonConceptProfilesAction, ProposeCanonUsageMeasuresAction])('refuses cross-user requests by an ordinary caller', async Action => {
    const result = await new Action().Run({
        Action: {} as RunActionParams['Action'], ContextUser: mockUser, Provider: mockProvider, Filters: [],
        Params: [{ Name: 'RequestForUserID', Type: 'Input', Value: GRAPH_B_ID }],
    });
    expect(result.ResultCode).toBe('ACCESS_DENIED');
});
