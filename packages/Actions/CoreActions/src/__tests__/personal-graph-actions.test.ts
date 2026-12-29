import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    AgentExecutionContext,
    EntityInfo,
    UserInfo,
    type IMetadataProvider,
    type RunViewParams,
} from '@memberjunction/core';
import {
    GraphEngine,
    PERSONAL_GRAPH_SCOPE_ENTITY_NAME,
    RegisterPersonalGraphAgentBindingEvaluator,
    type GraphSubgraph,
    type MJGraphEntity,
} from '@memberjunction/core-entities';
import type { ActionParam, RunActionParams } from '@memberjunction/actions-base';
import { GetGraphContextAction } from '../custom/data/get-graph-context.action';
import {
    QueryPersonalGraphAction,
    RecordPersonalContextAction,
    TraverseUserContextAction,
} from '../custom/data/personal-graph-actions';

const USERS_ENTITY_ID = 'E0238F34-2837-EF11-86D4-6045BDEE16E6';
const USER_A_ID = 'AAAAAAAA-0000-4000-8000-000000000001';
const PERSONAL_GRAPH_A_ID = '11111111-1111-4111-8111-000000000001';
const AGENT_ID = 'DDDDDDDD-0000-4000-8000-000000000004';

function makeUser(provider: IMetadataProvider): UserInfo {
    const u = new UserInfo(provider, {
        ID: USER_A_ID,
        Name: 'User A',
        Email: 'usera@example.org',
        Type: 'User',
        IsActive: true,
    });
    return u;
}

function makeProvider(): IMetadataProvider {
    const entities = [
        new EntityInfo({ ID: USERS_ENTITY_ID, Name: PERSONAL_GRAPH_SCOPE_ENTITY_NAME, BaseTable: 'User', BaseView: 'vwUsers', Status: 'Active' }),
        new EntityInfo({ ID: 'g-ent', Name: 'MJ: Graphs', BaseTable: 'Graph', BaseView: 'vwGraphs', Status: 'Active' }),
        new EntityInfo({ ID: 'c-ent', Name: 'MJ: Graph Concepts', BaseTable: 'GraphConcept', BaseView: 'vwGraphConcepts', Status: 'Active' }),
        new EntityInfo({ ID: 'e-ent', Name: 'MJ: Graph Edges', BaseTable: 'GraphEdge', BaseView: 'vwGraphEdges', Status: 'Active' }),
        new EntityInfo({ ID: 'ep-ent', Name: 'MJ: Graph Edge Providers', BaseTable: 'GraphEdgeProvider', BaseView: 'vwGraphEdgeProviders', Status: 'Active' }),
        new EntityInfo({ ID: 'a-ent', Name: 'CRM: Accounts', BaseTable: 'Account', BaseView: 'vwAccounts', Status: 'Active' }),
    ];
    const personalGraph = {
        ID: PERSONAL_GRAPH_A_ID,
        Name: 'Personal Graph (User A)',
        ScopeEntityID: USERS_ENTITY_ID,
        ScopeEntity: PERSONAL_GRAPH_SCOPE_ENTITY_NAME,
        ScopeRecordID: USER_A_ID,
        LoadMode: 'OnDemand',
        Status: 'Active',
        GraphTypeID: 'gt-personal',
    } as unknown as MJGraphEntity;

    const provider = {
        Entities: entities,
        EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
        RunView: vi.fn(async (params: RunViewParams) => {
            if (params.EntityName === 'MJ: Graphs') {
                return { Success: true, Results: [personalGraph], RowCount: 1, TotalRowCount: 1, ExecutionTime: 1, ErrorMessage: '' };
            }
            if (params.EntityName === 'MJ: Graph Edge Providers') {
                return { Success: true, Results: [{ ID: 'ep-1', IsActive: true }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 1, ErrorMessage: '' };
            }
            return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' };
        }),
    };
    return provider as unknown as IMetadataProvider;
}

function makeRunParams(user: UserInfo, inputParams: Record<string, unknown>): RunActionParams {
    const params: ActionParam[] = Object.entries(inputParams).map(([Name, Value]) => ({
        Name,
        Value,
        Type: 'Input',
    }));
    return {
        Action: {} as RunActionParams['Action'],
        ContextUser: user,
        Filters: [],
        Params: params,
    };
}

describe('Personal Context Graph Actions (Query / Record / Traverse)', () => {
    let provider: IMetadataProvider;
    let userA: UserInfo;

    beforeEach(() => {
        provider = makeProvider();
        userA = makeUser(provider);
        RegisterPersonalGraphAgentBindingEvaluator(null);
        vi.spyOn(GraphEngine.Instance, 'Config').mockResolvedValue();
        vi.spyOn(GraphEngine.Instance, 'DescribeForPrompt').mockReturnValue('Personal Graph Markdown');
    });

    afterEach(() => {
        RegisterPersonalGraphAgentBindingEvaluator(null);
        vi.restoreAllMocks();
    });

    it('blocks unbound agent from Query Personal Graph, Record Personal Context, and Traverse User Context even with the Skill', async () => {
        RegisterPersonalGraphAgentBindingEvaluator(async () => ({
            Allowed: false,
            ErrorCode: 'AGENT_PERSONAL_GRAPH_NOT_BOUND',
            Reason: 'User has not bound this agent.',
        }));

        await AgentExecutionContext.Instance.Run(
            { AgentID: AGENT_ID, AgentName: 'SkillOnlyAgent', ContextUser: userA },
            async () => {
                const qRes = await new QueryPersonalGraphAction().Run(makeRunParams(userA, { Question: 'Maya' }));
                expect(qRes.Success).toBe(false);
                expect(qRes.ResultCode).toBe('AGENT_PERSONAL_GRAPH_NOT_BOUND');

                const rRes = await new RecordPersonalContextAction().Run(
                    makeRunParams(userA, { ConceptName: 'Follow up with Maya', TargetEntityName: 'CRM: Accounts', TargetRecordID: 'acct-1' }),
                );
                expect(rRes.Success).toBe(false);
                expect(rRes.ResultCode).toBe('AGENT_PERSONAL_GRAPH_NOT_BOUND');

                const tRes = await new TraverseUserContextAction().Run(makeRunParams(userA, { InboxThreadID: 'thr-1' }));
                expect(tRes.Success).toBe(false);
                expect(tRes.ResultCode).toBe('AGENT_PERSONAL_GRAPH_NOT_BOUND');
            },
        );
    });

    it('allows ReadOnly bound agent to Query and Traverse Personal Graph, while refusing Record Personal Context', async () => {
        RegisterPersonalGraphAgentBindingEvaluator(async (_p, _u, _f, mode) =>
            mode === 'read'
                ? { Allowed: true }
                : { Allowed: false, ErrorCode: 'AGENT_PERSONAL_GRAPH_WRITE_NOT_BOUND', Reason: 'ReadOnly binding' },
        );

        const mockSubgraph: GraphSubgraph = {
            Nodes: [{ EntityName: 'CRM: Accounts', EntityID: 'a-ent', RecordID: 'acct-1', DisplayName: 'Acme Corp', Origin: 'Seed' }],
            Edges: [],
        };
        vi.spyOn(GraphEngine.Instance, 'EdgeProviders', 'get').mockReturnValue([
            { GraphID: PERSONAL_GRAPH_A_ID, DriverClass: 'InboxEntityLinkEdgeProvider', IsActive: true } as unknown as (typeof GraphEngine.Instance.EdgeProviders)[number],
        ]);
        vi.spyOn(GraphEngine.Instance, 'Subgraph').mockResolvedValue(mockSubgraph);
        vi.spyOn(GraphEngine.Instance, 'FilterReadableGraphs').mockResolvedValue([]);

        await AgentExecutionContext.Instance.Run(
            { AgentID: AGENT_ID, AgentName: 'BoundReadOnlyAgent', ContextUser: userA },
            async () => {
                const qRes = await new QueryPersonalGraphAction().Run(makeRunParams(userA, {}));
                expect(qRes.Success).toBe(true);
                expect(qRes.ResultCode).toBe('SUCCESS');

                const tRes = await new TraverseUserContextAction().Run(
                    makeRunParams(userA, { InboxThreadID: 'thr-1', IncludeCanon: false }),
                );
                expect(tRes.Success).toBe(true);

                const rRes = await new RecordPersonalContextAction().Run(
                    makeRunParams(userA, { ConceptName: 'Should Fail' }),
                );
                expect(rRes.Success).toBe(false);
                expect(rRes.ResultCode).toBe('AGENT_PERSONAL_GRAPH_WRITE_NOT_BOUND');
            },
        );
    });


    it('R2-M13/R2-M14/R2-M15: handles >2,000 personal concepts without truncation, validates AudienceReaders, and requires affirmative Answerability for authoritative Canon headings', async () => {
        RegisterPersonalGraphAgentBindingEvaluator(async () => ({ Allowed: true }));

        // Build 2,005 paged concepts so the exact target 'Quarterly Renewal' is at position 2,005 (page 9)
        const allConcepts = Array.from({ length: 2005 }, (_, i) => ({
            ID: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
            Name: i === 2004 ? 'Quarterly Renewal' : `Noise Concept ${i + 1}`,
            Description: i === 2004 ? 'Exact match beyond 2000' : 'Filler',
            ConceptType: 'Note',
        }));
        const conceptsEnt = new EntityInfo({ ID: '22222222-2222-4222-8222-222222222222', Name: 'MJ: Graph Concepts', BaseTable: 'GraphConcept', BaseView: 'vwGraphConcepts' });
        const pagedEntities = [...provider.Entities, conceptsEnt];
        const pagedProvider = {
            ...provider,
            Entities: pagedEntities,
            EntityByName: (name: string) => pagedEntities.find((e) => e.Name.toLowerCase() === name.toLowerCase()),
            RunView: vi.fn(async (params: RunViewParams) => {
                if (params.EntityName === 'MJ: Graphs') {
                    return {
                        Success: true,
                        Results: [{ ID: PERSONAL_GRAPH_A_ID, Name: 'Personal Graph', ScopeEntityID: USERS_ENTITY_ID, ScopeRecordID: USER_A_ID }],
                        RowCount: 1,
                        TotalRowCount: 1,
                        ExecutionTime: 1,
                        ErrorMessage: '',
                    };
                }
                if (params.EntityName === 'MJ: Graph Edge Providers') {
                    return { Success: true, Results: [{ ID: 'ep-1', IsActive: true }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 1, ErrorMessage: '' };
                }
                if (params.EntityName === 'MJ: Graph Concepts') {
                    const start = params.StartRow ?? 0;
                    const max = params.MaxRows ?? 250;
                    const slice = allConcepts.slice(start, start + max);
                    return {
                        Success: true,
                        Results: slice,
                        RowCount: slice.length,
                        TotalRowCount: allConcepts.length,
                        ExecutionTime: 1,
                        ErrorMessage: '',
                    };
                }
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' };
            }),
        } as unknown as IMetadataProvider;
        const pagedUser = makeUser(pagedProvider);

        let registeredEdgeProviders: Array<{ GraphID: string; DriverClass: string; IsActive: boolean }> = [
            { GraphID: PERSONAL_GRAPH_A_ID, DriverClass: 'InboxEntityLinkEdgeProvider', IsActive: true },
        ];
        vi.spyOn(GraphEngine.Instance, 'EdgeProviders', 'get').mockImplementation(
            () => registeredEdgeProviders as unknown as (typeof GraphEngine.Instance.EdgeProviders),
        );
        // R2-M14: Question matching concept #2005 MUST surface it as seed #1!
        const subSpy = vi.spyOn(GraphEngine.Instance, 'Subgraph').mockResolvedValue({ Nodes: [{ EntityName: 'MJ: Graph Concepts', EntityID: conceptsEnt.ID, RecordID: allConcepts[2004]!.ID, DisplayName: 'Quarterly Renewal', Origin: 'Seed' }], Edges: [] });
        vi.spyOn(GraphEngine.Instance, 'FilterReadableGraphs').mockResolvedValue([]);
        const qRes = await new QueryPersonalGraphAction().Run(makeRunParams(pagedUser, { Question: 'Quarterly Renewal' }));
        expect(qRes.Success).toBe(true);
        const passedSeeds = subSpy.mock.calls[0]?.[1] as Array<{ RecordID: string }> | undefined;
        expect(passedSeeds?.[0]?.RecordID).toBe(allConcepts[2004]!.ID);

        // R2-M13: Newly created InboxEntityLinkEdgeProvider registration triggers GraphEngine.Config(true)
        registeredEdgeProviders = [];
        const configSpy = vi.spyOn(GraphEngine.Instance, 'Config').mockImplementation(async () => {
            registeredEdgeProviders = [{ GraphID: PERSONAL_GRAPH_A_ID, DriverClass: 'InboxEntityLinkEdgeProvider', IsActive: true }];
        });
        const savedReg = { GraphID: '', DriverClass: '', ConfigJSON: '', IsActive: false, Save: vi.fn().mockResolvedValue(true) };
        const regEntities = [
            ...pagedEntities,
            new EntityInfo({ ID: '33333333-3333-4333-8333-333333333333', Name: 'MJ: Graph Edge Providers', BaseTable: 'GraphEdgeProvider', BaseView: 'vwGraphEdgeProviders' }),
            new EntityInfo({ ID: '44444444-4444-4444-8444-444444444444', Name: 'MJ: Inbox Threads', BaseTable: 'InboxThread', BaseView: 'vwInboxThreads' }),
        ];
        const regProvider = {
            ...pagedProvider,
            Entities: regEntities,
            EntityByName: (name: string) => regEntities.find((e) => e.Name.toLowerCase() === name.toLowerCase()),
            RunView: vi.fn(async (params: RunViewParams) => {
                if (params.EntityName === 'MJ: Graphs') {
                    return { Success: true, Results: [{ ID: PERSONAL_GRAPH_A_ID, Name: 'Personal Graph', ScopeEntityID: USERS_ENTITY_ID, ScopeRecordID: USER_A_ID }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 1, ErrorMessage: '' };
                }
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' };
            }),
            GetEntityObject: vi.fn(async () => savedReg),
        } as unknown as IMetadataProvider;
        const regUser = makeUser(regProvider);
        const regRes = await new TraverseUserContextAction().Run(makeRunParams(regUser, { InboxThreadID: 'thr-1', IncludeCanon: false }));
        expect(regRes.Success).toBe(true);
        expect(savedReg.Save).toHaveBeenCalledTimes(1);
        expect(configSpy).toHaveBeenCalledWith(true, regUser, regProvider);

        // R2-M15: Invalid AudienceReaders fails closed cleanly!
        const badAud = await new TraverseUserContextAction().Run(
            makeRunParams(pagedUser, { InboxThreadID: 'thr-1', AudienceReaders: 'not-an-array' }),
        );
        expect(badAud.Success).toBe(false);

        // R2-M15: Arbitrary unverified reader object carrying only { ID } MUST be rejected when not resolved in MJ: Users!
        const forgedAud = await new TraverseUserContextAction().Run(
            makeRunParams(pagedUser, { InboxThreadID: 'thr-1', AudienceReaders: [{ ID: 'forged-user-obj' }] }),
        );
        expect(forgedAud.Success).toBe(false);

        // R2-M15: Absent Answerability or low coverage MUST NOT receive an authoritative Canon heading!
        vi.spyOn(GraphEngine.Instance, 'GraphTypes', 'get').mockReturnValue([
            { ID: 'gt-canon', IsCanon: true } as unknown as (typeof GraphEngine.Instance.GraphTypes)[number],
        ]);
        vi.spyOn(GraphEngine.Instance, 'FilterReadableGraphs').mockResolvedValue([
            { ID: '99999999-9999-4999-8999-999999999999', Name: 'Org Canon', GraphTypeID: 'gt-canon', ScopeEntityID: null, ScopeRecordID: null } as unknown as MJGraphEntity,
        ]);
        const canonRunSpy = vi.spyOn(GetGraphContextAction.prototype, 'Run').mockResolvedValue({
            Success: true,
            ResultCode: 'SUCCESS',
            PromptText: 'Partial canon note',
            Subgraph: {
                Nodes: [{ EntityName: 'MJ: Graph Concepts', EntityID: conceptsEnt.ID, RecordID: 'c-canon-1', DisplayName: 'Renewal Policy', Origin: 'Seed' }],
                Edges: [],
            },
            Answerability: { CoverageScore: 0.85, OpenContradictions: [], AmbiguousTerms: [], UnknownTerms: [] },
        } as unknown as Awaited<ReturnType<GetGraphContextAction['Run']>>);
        const lowCovRunParams = makeRunParams(pagedUser, { InboxThreadID: 'thr-1', Question: 'renewal', IncludeCanon: true });
        const lowCov = await new TraverseUserContextAction().Run(lowCovRunParams);
        expect(lowCov.Success).toBe(true);
        const lowCovPrompt = String(lowCovRunParams.Params.find((p) => p.Name === 'PromptText')?.Value ?? '');
        expect(lowCovPrompt).not.toContain('Authoritative;');
        expect(lowCovPrompt).toMatch(/Partial \/ Unverified Coverage/i);

        // Absent Answerability MUST also receive Partial / Unverified Coverage (never Authoritative)
        canonRunSpy.mockResolvedValueOnce({
            Success: true,
            ResultCode: 'SUCCESS',
            PromptText: 'Unverified canon note',
            Subgraph: {
                Nodes: [{ EntityName: 'MJ: Graph Concepts', EntityID: conceptsEnt.ID, RecordID: 'c-canon-2', DisplayName: 'Renewal Policy', Origin: 'Seed' }],
                Edges: [],
            },
        } as unknown as Awaited<ReturnType<GetGraphContextAction['Run']>>);
        const absentRunParams = makeRunParams(pagedUser, { InboxThreadID: 'thr-1', Question: 'renewal', IncludeCanon: true });
        const absentAns = await new TraverseUserContextAction().Run(absentRunParams);
        expect(absentAns.Success).toBe(true);
        const absentPrompt = String(absentRunParams.Params.find((p) => p.Name === 'PromptText')?.Value ?? '');
        expect(absentPrompt).not.toContain('Authoritative;');
        expect(absentPrompt).toMatch(/Partial \/ Unverified Coverage/i);
    });
});
