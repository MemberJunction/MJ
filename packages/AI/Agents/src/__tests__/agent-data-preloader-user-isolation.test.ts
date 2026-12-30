import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJAIAgentDataSourceEntity } from '@memberjunction/core-entities';

const mockRunView = vi.fn();
vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        RunView: class {
            async RunView(params: unknown, user: unknown) {
                return mockRunView(params, user);
            }
        },
        ProjectEntityValueRowsForUser: (_md: unknown, _entity: unknown, rows: Record<string, unknown>[]) => rows,
    };
});

vi.mock('@memberjunction/aiengine', () => ({
    AIEngine: {
        Instance: {
            Config: vi.fn().mockResolvedValue(undefined),
            AgentDataSources: [],
        },
    },
}));

import { AIEngine } from '@memberjunction/aiengine';
import { AgentDataPreloader } from '../AgentDataPreloader';

function makeProvider(): IMetadataProvider {
    return {
        EntityByName: () => ({ Name: 'Contacts', Fields: [] }),
    } as unknown as IMetadataProvider;
}

function makeSource(policy: 'PerAgent' | 'PerRun'): MJAIAgentDataSourceEntity {
    return {
        ID: '11111111-1111-1111-1111-111111111111',
        AgentID: '22222222-2222-2222-2222-222222222222',
        Name: 'ContactsList',
        SourceType: 'RunView',
        EntityName: 'Contacts',
        Status: 'Active',
        DestinationType: 'Data',
        DestinationPath: 'contacts',
        CachePolicy: policy,
        CacheTimeoutSeconds: 60,
        ExecutionOrder: 1,
        ResultType: 'entity_object',
    } as unknown as MJAIAgentDataSourceEntity;
}

describe('AgentDataPreloader security isolation', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        AgentDataPreloader.Instance.ClearAgentCache();
        AgentDataPreloader.Instance.ClearRunCache('run-1');
    });

    it('fails closed when acting user is missing', async () => {
        const provider = makeProvider();
        const res = await AgentDataPreloader.Instance.PreloadAgentData(
            '22222222-2222-2222-2222-222222222222',
            undefined as unknown as UserInfo,
            'run-1',
            provider,
        );
        expect(res.loadedSources).toEqual([]);
        expect(res.failedSources[0]?.errorMessage).toContain('acting user');
    });

    it('isolates PerAgent cache entries by acting user and clones cached rows', async () => {
        const source = makeSource('PerAgent');
        (AIEngine.Instance as unknown as { AgentDataSources: MJAIAgentDataSourceEntity[] }).AgentDataSources = [source];
        const provider = makeProvider();
        const alice = { ID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' } as UserInfo;
        const bob = { ID: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb' } as UserInfo;

        mockRunView.mockImplementation(async (params: { ResultType: string }, user: UserInfo) => {
            expect(params.ResultType).toBe('simple');
            return { Success: true, Results: [{ owner: user.ID }] };
        });

        const aliceFirst = await AgentDataPreloader.Instance.PreloadAgentData(source.AgentID, alice, undefined, provider);
        const bobFirst = await AgentDataPreloader.Instance.PreloadAgentData(source.AgentID, bob, undefined, provider);
        expect(mockRunView).toHaveBeenCalledTimes(2);
        expect((aliceFirst.data.contacts as Array<{ owner: string }>)[0].owner).toBe(alice.ID);
        expect((bobFirst.data.contacts as Array<{ owner: string }>)[0].owner).toBe(bob.ID);

        // Mutating returned rows does not poison the cache for subsequent reads.
        (aliceFirst.data.contacts as Array<{ owner: string }>)[0].owner = 'mutated';
        const aliceSecond = await AgentDataPreloader.Instance.PreloadAgentData(source.AgentID, alice, undefined, provider);
        expect(mockRunView).toHaveBeenCalledTimes(2);
        expect((aliceSecond.data.contacts as Array<{ owner: string }>)[0].owner).toBe(alice.ID);
    });

    it('isolates PerRun cache entries by provider and acting user', async () => {
        const source = makeSource('PerRun');
        (AIEngine.Instance as unknown as { AgentDataSources: MJAIAgentDataSourceEntity[] }).AgentDataSources = [source];
        const providerA = makeProvider();
        const providerB = makeProvider();
        const alice = { ID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' } as UserInfo;

        let call = 0;
        mockRunView.mockImplementation(async () => ({ Success: true, Results: [{ seq: ++call }] }));

        const first = await AgentDataPreloader.Instance.PreloadAgentData(source.AgentID, alice, 'run-1', providerA);
        const second = await AgentDataPreloader.Instance.PreloadAgentData(source.AgentID, alice, 'run-1', providerB);
        expect(mockRunView).toHaveBeenCalledTimes(2);
        expect((first.data.contacts as Array<{ seq: number }>)[0].seq).toBe(1);
        expect((second.data.contacts as Array<{ seq: number }>)[0].seq).toBe(2);
    });

    it('forwards source.MaxRows to RunQuery preloading', async () => {
        const caller = { ID: '11111111-1111-4111-8111-111111111111', IsActive: true } as UserInfo;
        const preloader = new AgentDataPreloader();
        const runQuerySpy = vi.fn().mockResolvedValue({ Success: true, Results: [{ ID: '1' }] });
        const provider = {
            RunQuery: runQuerySpy,
            EntityByName: () => undefined,
        } as unknown as IMetadataProvider;
        const source = {
            Name: 'TopMetrics',
            SourceType: 'RunQuery',
            QueryName: 'Daily Metrics',
            CategoryPath: 'Analytics',
            MaxRows: 25,
            CacheTimeoutSeconds: 0,
            DestinationType: 'Payload',
            DestinationPath: 'metrics',
            Status: 'Active',
        } as unknown as MJAIAgentDataSourceEntity;
        const result = await (preloader as unknown as {
            executeRunQuery: (s: MJAIAgentDataSourceEntity, u: UserInfo, p?: IMetadataProvider) => Promise<object[]>;
        }).executeRunQuery(source, caller, provider);
        expect(result).toEqual([{ ID: '1' }]);
        expect(runQuerySpy).toHaveBeenCalledWith(expect.objectContaining({ QueryName: 'Daily Metrics', MaxRows: 25 }), caller);
    });
});
