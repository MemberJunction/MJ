import { describe, it, expect, vi, beforeEach } from 'vitest';
import { InMemoryLocalStorageProvider } from '@memberjunction/core';
import type { IMetadataProvider, IRunViewProvider, RunViewParams, RunViewResult, UserInfo } from '@memberjunction/core';
import type { MJAIAgentRunEntity } from '@memberjunction/core-entities';
import {
    InstrumentedLocalStorageProvider,
    SEEDED_RLS_ENTITY,
    type IntegrationCheckContext,
    type RlsFixture,
} from '@memberjunction/testing-integration';
import { CheckRls7ClientSmartCacheNoCrossServe } from '../checks/rls-isolation.checks';

interface FakeProvider extends IMetadataProvider, IRunViewProvider {
    InstanceConnectionString: string;
}

function makeUser(id: string, email: string): UserInfo {
    return { ID: id, Email: email, Name: email } as UserInfo;
}

function makeFixture(entityName: string): RlsFixture {
    const userA = makeUser('11111111-1111-1111-1111-111111111111', 'user-a@example.test');
    const userB = makeUser('22222222-2222-2222-2222-222222222222', 'user-b@example.test');
    return {
        UserA: userA,
        UserB: userB,
        EntityName: entityName,
        Usable: true,
        ClauseA: `(UserID = '${userA.ID}')`,
        ClauseB: `(UserID = '${userB.ID}')`,
    };
}

describe('CheckRls7ClientSmartCacheNoCrossServe', () => {
    let storage: InstrumentedLocalStorageProvider;

    beforeEach(() => {
        storage = new InstrumentedLocalStorageProvider(new InMemoryLocalStorageProvider());
    });

    it('seeds a self-cleaning MJ: AI Agent Runs row, uses a cold filter, waits for async cache write, and deletes the row', async () => {
        const fx = makeFixture(SEEDED_RLS_ENTITY);
        const runViewCalls: RunViewParams[] = [];
        const saveSpy = vi.fn().mockResolvedValue(true);
        const deleteSpy = vi.fn().mockResolvedValue(true);
        const newRecordSpy = vi.fn();

        const fakeRun = {
            ID: '33333333-3333-3333-3333-333333333333',
            AgentID: '',
            UserID: '',
            Status: '',
            StartedAt: new Date(0),
            NewRecord: newRecordSpy,
            Save: saveSpy,
            Delete: deleteSpy,
            LatestResult: { CompleteMessage: '' },
        } as unknown as MJAIAgentRunEntity;

        const provider = {
            InstanceConnectionString: 'test-client-conn',
            GetEntityObject: vi.fn().mockResolvedValue(fakeRun),
            RunView: vi.fn(async (params: RunViewParams): Promise<RunViewResult> => {
                runViewCalls.push(params);
                if (params.EntityName === 'MJ: AI Agents') {
                    return { Success: true, Results: [{ ID: '44444444-4444-4444-4444-444444444444' }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 1, ErrorMessage: '', UserViewRunID: '' };
                }
                if (params.EntityName === SEEDED_RLS_ENTITY && params.CacheLocal && runViewCalls.filter(c => c.EntityName === SEEDED_RLS_ENTITY).length === 1) {
                    // Simulate ProviderBase's fire-and-forget client RunViewCache write settling asynchronously.
                    setTimeout(() => {
                        void storage.SetItem('rls7-slot', { results: [{ ID: fakeRun.ID }] }, 'RunViewCache');
                    }, 30);
                }
                return { Success: true, Results: [{ ID: fakeRun.ID }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 1, ErrorMessage: '', UserViewRunID: '' };
            }),
            RunViews: vi.fn(),
        } as unknown as FakeProvider;

        const ctx = {
            Provider: provider,
            User: makeUser('00000000-0000-0000-0000-000000000000', 'system@example.test'),
            Storage: storage,
            RlsFixture: fx,
        } as unknown as IntegrationCheckContext;

        await CheckRls7ClientSmartCacheNoCrossServe(ctx);

        expect(newRecordSpy).toHaveBeenCalledTimes(1);
        expect(fakeRun.AgentID).toBe('44444444-4444-4444-4444-444444444444');
        expect(fakeRun.UserID).toBe(fx.UserA.ID);
        expect(saveSpy).toHaveBeenCalledTimes(1);
        expect(deleteSpy).toHaveBeenCalledTimes(1);

        const rlsCalls = runViewCalls.filter(c => c.EntityName === SEEDED_RLS_ENTITY);
        expect(rlsCalls).toHaveLength(2);
        expect(rlsCalls[0].ExtraFilter).toMatch(/^'rls7-\d+' <> 'zzz-cache-test-marker'$/);
        expect(rlsCalls[1].ExtraFilter).toBe(rlsCalls[0].ExtraFilter);
        expect(storage.SetCount('RunViewCache')).toBeGreaterThan(0);
    });

    it('cleans up the seeded MJ: AI Agent Runs row even if the check fails', async () => {
        const fx = makeFixture(SEEDED_RLS_ENTITY);
        const deleteSpy = vi.fn().mockResolvedValue(true);
        const fakeRun = {
            ID: '55555555-5555-5555-5555-555555555555',
            AgentID: '',
            UserID: '',
            Status: '',
            StartedAt: new Date(0),
            NewRecord: vi.fn(),
            Save: vi.fn().mockResolvedValue(true),
            Delete: deleteSpy,
            LatestResult: { CompleteMessage: '' },
        } as unknown as MJAIAgentRunEntity;

        const provider = {
            InstanceConnectionString: 'test-client-conn',
            GetEntityObject: vi.fn().mockResolvedValue(fakeRun),
            RunView: vi.fn(async (params: RunViewParams): Promise<RunViewResult> => {
                if (params.EntityName === 'MJ: AI Agents') {
                    return { Success: true, Results: [{ ID: '44444444-4444-4444-4444-444444444444' }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 1, ErrorMessage: '', UserViewRunID: '' };
                }
                return { Success: false, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: 'simulated wire error', UserViewRunID: '' };
            }),
            RunViews: vi.fn(),
        } as unknown as FakeProvider;

        const ctx = {
            Provider: provider,
            User: makeUser('00000000-0000-0000-0000-000000000000', 'system@example.test'),
            Storage: storage,
            RlsFixture: fx,
        } as unknown as IntegrationCheckContext;

        await expect(CheckRls7ClientSmartCacheNoCrossServe(ctx)).rejects.toThrow('User A client RunView failed: simulated wire error');
        expect(deleteSpy).toHaveBeenCalledTimes(1);
    });

    it('does not seed an MJ: AI Agent Runs row when fixture targets another entity', async () => {
        const fx = makeFixture('MJ: User Roles');
        const getEntityObjectSpy = vi.fn();

        const provider = {
            InstanceConnectionString: 'test-client-conn',
            GetEntityObject: getEntityObjectSpy,
            RunView: vi.fn(async (): Promise<RunViewResult> => {
                void storage.SetItem('rls7-other-slot', { results: [{ ID: 'row-1' }] }, 'RunViewCache');
                return { Success: true, Results: [{ ID: 'row-1' }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 1, ErrorMessage: '', UserViewRunID: '' };
            }),
            RunViews: vi.fn(),
        } as unknown as FakeProvider;

        const ctx = {
            Provider: provider,
            User: makeUser('00000000-0000-0000-0000-000000000000', 'system@example.test'),
            Storage: storage,
            RlsFixture: fx,
        } as unknown as IntegrationCheckContext;

        await CheckRls7ClientSmartCacheNoCrossServe(ctx);
        expect(getEntityObjectSpy).not.toHaveBeenCalled();
        expect(storage.SetCount('RunViewCache')).toBeGreaterThan(0);
    });
});
