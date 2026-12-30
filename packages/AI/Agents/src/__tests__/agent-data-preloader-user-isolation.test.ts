/**
 * The PerAgent cache of AgentDataPreloader holds rows loaded under one user's permissions. These
 * tests prove a second user is never served the first user's cached rows, and that each user still
 * gets their own cache hits.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { dataSources, runViewCalls, queryRows } = vi.hoisted(() => ({
    dataSources: [] as Array<Record<string, unknown>>,
    runViewCalls: [] as string[],
    queryRows: [] as object[],
}));

vi.mock('@memberjunction/aiengine', () => ({
    AIEngine: {
        Instance: {
            Config: vi.fn().mockResolvedValue(undefined),
            get AgentDataSources() { return dataSources; },
        },
    },
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    class FakeRunView {
        async RunView(_params: unknown, user: { ID: string }) {
            runViewCalls.push(user.ID);
            return { Success: true, Results: [{ VisibleTo: user.ID }] };
        }
    }
    class FakeRunQuery {
        async RunQuery(_params: object, user: { ID: string }) {
            runViewCalls.push(user.ID);
            return { Success: true, Results: queryRows };
        }
    }
    return { ...actual, RunView: FakeRunView, RunQuery: FakeRunQuery };
});

import { AgentDataPreloader } from '../AgentDataPreloader';
import { BaseEntity, EntityInfo, IMetadataProvider, Metadata, type UserInfo } from '@memberjunction/core';

const AGENT_ID = 'agent-cache-isolation';
const USER_A = { ID: 'USER-A', Name: 'Alice' } as UserInfo;
const USER_B = { ID: 'user-b', Name: 'Bob' } as UserInfo;

function addPerAgentSource(): void {
    dataSources.length = 0;
    dataSources.push({
        AgentID: AGENT_ID,
        Name: 'Salaries',
        Status: 'Active',
        ExecutionOrder: 1,
        SourceType: 'RunView',
        EntityName: 'Employees',
        DestinationType: 'Data',
        DestinationPath: null,
        CachePolicy: 'PerAgent',
        CacheTimeoutSeconds: 300,
    });
}

describe('AgentDataPreloader PerAgent cache', () => {
    beforeEach(() => {
        AgentDataPreloader.Instance.ClearAgentCache();
        runViewCalls.length = 0;
        Metadata.Provider = { Entities: [], EntityByName: () => ({ Name: 'Employees', Fields: [] }) } as unknown as IMetadataProvider;
        addPerAgentSource();
    });

    it("never serves user A's preloaded rows to user B", async () => {
        const first = await AgentDataPreloader.Instance.PreloadAgentData(AGENT_ID, USER_A);
        const second = await AgentDataPreloader.Instance.PreloadAgentData(AGENT_ID, USER_B);

        expect(first.data.Salaries).toEqual([{ VisibleTo: 'USER-A' }]);
        expect(second.data.Salaries).toEqual([{ VisibleTo: 'user-b' }]);
        expect(runViewCalls).toEqual(['USER-A', 'user-b']);
    });

    it('still serves a user their own cached rows, whatever the case of their ID', async () => {
        await AgentDataPreloader.Instance.PreloadAgentData(AGENT_ID, USER_A);
        const again = await AgentDataPreloader.Instance.PreloadAgentData(AGENT_ID, { ...USER_A, ID: 'user-a' } as UserInfo);

        expect(again.data.Salaries).toEqual([{ VisibleTo: 'USER-A' }]);
        expect(runViewCalls).toEqual(['USER-A']);
    });

    it('refuses a missing acting user before reading data', async () => {
        const failure = await AgentDataPreloader.Instance.PreloadAgentData(AGENT_ID, { Name: 'anonymous' } as UserInfo);
        expect(failure.failedSources[0].errorMessage).toMatch(/acting user/);
        await AgentDataPreloader.Instance.PreloadAgentData(AGENT_ID, USER_B);

        expect(runViewCalls).toEqual(['user-b']);
    });

    it.each(['PerRun', 'PerAgent'])('isolates %s results across users, providers and source changes', async policy => {
        dataSources[0].CachePolicy = policy;
        const preloader = AgentDataPreloader.Instance;
        const first = Metadata.Provider;
        const second = { ...first } as IMetadataProvider;
        const run = 'one-run';
        const read = (provider: IMetadataProvider, user: UserInfo) => preloader.PreloadAgentData(AGENT_ID, user, run, provider);
        try {
            const result = await read(first, USER_A);
            expect(result.failedSources).toEqual([]);
            (result.data.Salaries as object[]).length = 0;
            expect((await read(first, USER_A)).data.Salaries).toEqual([{ VisibleTo: USER_A.ID }]);
            await read(first, USER_B);
            await read(second, USER_A);
            dataSources[0].ExtraFilter = 'Active = 1';
            await read(first, USER_A);
            expect(runViewCalls).toEqual([USER_A.ID, USER_B.ID, USER_A.ID, USER_A.ID]);
            preloader.ClearRunCache(run);
            await read(first, USER_A);
            expect(runViewCalls).toHaveLength(policy === 'PerRun' ? 5 : 4);
        } finally {
            preloader.ClearRunCache(run);
        }
    });

    it('retains authorized query columns and materializes returned entities before caching', async () => {
        class Employee extends BaseEntity {}
        const info = new EntityInfo({ ID: 'employees', Name: 'Employees', BaseTable: 'Employee', BaseView: 'vwEmployees',
            SchemaName: 'dbo', Fields: [] });
        const employee = new Employee(info);
        vi.spyOn(employee, 'GetAll').mockReturnValue({ Name: 'Ann' });
        queryRows.splice(0, queryRows.length, { Total: 3 }, employee);
        Object.assign(dataSources[0], { SourceType: 'RunQuery', QueryName: 'Report' });
        const read = () => AgentDataPreloader.Instance.PreloadAgentData(AGENT_ID, USER_A);
        const result = await read();
        expect(result.failedSources).toEqual([]);
        expect(result.data.Salaries).toEqual([{ Total: 3 }, { Name: 'Ann' }]);
        expect((await read()).data.Salaries).toEqual(result.data.Salaries);
        expect(runViewCalls).toEqual([USER_A.ID]);
    });

    it('bounds the PerAgent cache: least-recently-used entries are evicted past the cap', async () => {
        const cap = AgentDataPreloader.MAX_PER_AGENT_CACHE_ENTRIES;
        const users = Array.from({ length: cap + 5 }, (_, i) => ({ ID: `user-${i}`, Name: `U${i}` }) as UserInfo);
        for (const u of users) {
            await AgentDataPreloader.Instance.PreloadAgentData(AGENT_ID, u);
        }
        expect(runViewCalls).toHaveLength(cap + 5);

        // Oldest user was evicted -> reloads from the source; newest is still a cache hit.
        runViewCalls.length = 0;
        await AgentDataPreloader.Instance.PreloadAgentData(AGENT_ID, users[users.length - 1]);
        expect(runViewCalls).toHaveLength(0);
        await AgentDataPreloader.Instance.PreloadAgentData(AGENT_ID, users[0]);
        expect(runViewCalls).toEqual(['user-0']);
    });
});
