import { afterEach, describe, expect, it, vi } from 'vitest';
import { BaseEntity, type IMetadataProvider, type RunViewParams, type RunViewResult, type UserInfo } from '@memberjunction/core';
import { MJEventType, MJGlobal } from '@memberjunction/global';
import { GraphEngine } from '../../graph/GraphEngine';
import { SearchEngineBase } from '../../engines/SearchEngineBase';
import { CanonMetadataRows, IDS, MakeUser } from './graphTestFixtures';

interface Deferred<T> {
    promise: Promise<T>;
    resolve: (value: T) => void;
}

function createDeferred<T>(): Deferred<T> {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((res) => {
        resolve = res;
    });
    return { promise, resolve };
}

function raiseEntitySave(entityName: string): void {
    MJGlobal.Instance.RaiseEvent({
        component: {},
        event: MJEventType.ComponentEvent,
        eventCode: BaseEntity.BaseEventCode,
        args: {
            type: 'save',
            entityName,
        },
    });
}

describe('GraphEngine.HasActiveCanonGraphs in-flight invalidation and user isolation', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('starts a fresh probe when invalidation occurs while an earlier probe is in flight', async () => {
        const userAdmin = MakeUser('11111111-1111-4111-8111-111111111111', ['Admin']);
        let hasActiveGraph = false;
        let runViewsCalls = 0;
        const firstGate = createDeferred<void>();
        const firstStarted = createDeferred<void>();

        const provider = {
            EntityByName: (name: string) => ({
                Name: name,
                UserExemptFromRowLevelSecurity: () => true,
            }),
            RunViews: async (paramsList: RunViewParams[]) => {
                runViewsCalls++;
                const snapshotActive = hasActiveGraph;
                if (runViewsCalls === 1) {
                    firstStarted.resolve();
                    await firstGate.promise;
                }
                const graphsRows = snapshotActive
                    ? [{ ID: IDS.GraphCanon, Name: 'Active Canon', GraphTypeID: IDS.GraphTypeCanon, Status: 'Active' }]
                    : [];
                const typesRows = CanonMetadataRows()['MJ: Graph Types'];
                return paramsList.map((p) => ({
                    Success: true,
                    ErrorMessage: '',
                    Results: p.EntityName === 'MJ: Graphs' ? graphsRows : typesRows,
                }));
            },
        } as unknown as IMetadataProvider;

        const probe1 = GraphEngine.Instance.HasActiveCanonGraphs(userAdmin, provider);
        await firstStarted.promise;

        // Create an active Canon graph and emit save invalidation while probe 1 is still pending.
        hasActiveGraph = true;
        raiseEntitySave('MJ: Graphs');

        // Caller 2 arrives after invalidation while probe 1 is still in flight.
        const probe2 = GraphEngine.Instance.HasActiveCanonGraphs(userAdmin, provider);
        await Promise.resolve();
        firstGate.resolve();

        const [probe1Result, probe2Result] = await Promise.all([probe1, probe2]);
        expect(probe1Result).toBe(false);
        expect(probe2Result).toBe(true);
        expect(runViewsCalls).toBe(2);
        expect(await GraphEngine.Instance.HasActiveCanonGraphs(userAdmin, provider)).toBe(true);
    });

    it('isolates in-flight probes between row-level-filtered callers and exempt callers', async () => {
        const userRestricted = MakeUser('22222222-2222-4222-8222-222222222222', ['Viewer']);
        const userAdmin = MakeUser('33333333-3333-4333-8333-333333333333', ['Admin']);

        const restrictedGate = createDeferred<void>();
        const restrictedStarted = createDeferred<void>();
        let runViewsCalls = 0;

        const provider = {
            EntityByName: (name: string) => ({
                Name: name,
                UserExemptFromRowLevelSecurity: (user?: UserInfo) => user?.ID === userAdmin.ID,
            }),
            RunViews: async (paramsList: RunViewParams[], contextUser?: UserInfo) => {
                runViewsCalls++;
                const isAdmin = contextUser?.ID === userAdmin.ID;
                if (!isAdmin) {
                    restrictedStarted.resolve();
                    await restrictedGate.promise;
                }
                const graphsRows = isAdmin
                    ? [{ ID: IDS.GraphCanon, Name: 'Active Canon', GraphTypeID: IDS.GraphTypeCanon, Status: 'Active' }]
                    : [];
                const typesRows = CanonMetadataRows()['MJ: Graph Types'];
                return paramsList.map((p) => ({
                    Success: true,
                    ErrorMessage: '',
                    Results: p.EntityName === 'MJ: Graphs' ? graphsRows : typesRows,
                }));
            },
        } as unknown as IMetadataProvider;

        const restrictedProbe = GraphEngine.Instance.HasActiveCanonGraphs(userRestricted, provider);
        await restrictedStarted.promise;

        // Exempt caller must not coalesce onto the restricted caller's in-flight probe.
        const adminProbe = GraphEngine.Instance.HasActiveCanonGraphs(userAdmin, provider);
        await Promise.resolve();
        restrictedGate.resolve();

        const [restrictedResult, adminResult] = await Promise.all([restrictedProbe, adminProbe]);
        expect(restrictedResult).toBe(false);
        expect(adminResult).toBe(true);
        expect(runViewsCalls).toBe(2);
    });

    it('isolates in-flight probes between two different row-level-filtered callers', async () => {
        const userA = MakeUser('44444444-4444-4444-8444-444444444444', ['Viewer']);
        const userB = MakeUser('55555555-5555-4555-8555-555555555555', ['Viewer']);

        const userAGate = createDeferred<void>();
        const userAStarted = createDeferred<void>();
        let runViewsCalls = 0;

        const provider = {
            EntityByName: (name: string) => ({
                Name: name,
                UserExemptFromRowLevelSecurity: () => false,
            }),
            RunViews: async (paramsList: RunViewParams[], contextUser?: UserInfo) => {
                runViewsCalls++;
                const isUserB = contextUser?.ID === userB.ID;
                if (!isUserB) {
                    userAStarted.resolve();
                    await userAGate.promise;
                }
                const graphsRows = isUserB
                    ? [{ ID: IDS.GraphCanon, Name: 'User B Canon', GraphTypeID: IDS.GraphTypeCanon, Status: 'Active' }]
                    : [];
                const typesRows = CanonMetadataRows()['MJ: Graph Types'];
                return paramsList.map((p) => ({
                    Success: true,
                    ErrorMessage: '',
                    Results: p.EntityName === 'MJ: Graphs' ? graphsRows : typesRows,
                }));
            },
        } as unknown as IMetadataProvider;

        const probeA = GraphEngine.Instance.HasActiveCanonGraphs(userA, provider);
        await userAStarted.promise;

        const probeB = GraphEngine.Instance.HasActiveCanonGraphs(userB, provider);
        await Promise.resolve();
        userAGate.resolve();

        const [resultA, resultB] = await Promise.all([probeA, probeB]);
        expect(resultA).toBe(false);
        expect(resultB).toBe(true);
        expect(runViewsCalls).toBe(2);
    });
});

describe('SearchEngineBase.HasActiveAgentScopes in-flight invalidation and user isolation', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('starts a fresh probe when invalidation occurs while an earlier probe is in flight', async () => {
        const userAdmin = MakeUser('11111111-1111-4111-8111-111111111111', ['Admin']);
        let hasScopeRow = false;
        let runViewCalls = 0;
        const firstGate = createDeferred<void>();
        const firstStarted = createDeferred<void>();

        const provider = {
            EntityByName: (name: string) =>
                name === 'MJ: AI Agent Search Scopes'
                    ? {
                          Name: name,
                          UserExemptFromRowLevelSecurity: () => true,
                      }
                    : undefined,
            RunView: async (): Promise<RunViewResult<unknown>> => {
                runViewCalls++;
                const snapshotHasScope = hasScopeRow;
                if (runViewCalls === 1) {
                    firstStarted.resolve();
                    await firstGate.promise;
                }
                const rows = snapshotHasScope
                    ? [{ AgentID: 'agent-1', Status: 'Active', Phase: 'PreExecution', StartAt: null, EndAt: null }]
                    : [];
                return { Success: true, ErrorMessage: '', Results: rows } as unknown as RunViewResult<unknown>;
            },
        } as unknown as IMetadataProvider;

        const probe1 = SearchEngineBase.Instance.HasActiveAgentScopes('agent-1', 'PreExecution', userAdmin, provider);
        await firstStarted.promise;

        hasScopeRow = true;
        raiseEntitySave('MJ: AI Agent Search Scopes');

        const probe2 = SearchEngineBase.Instance.HasActiveAgentScopes('agent-1', 'PreExecution', userAdmin, provider);
        await Promise.resolve();
        firstGate.resolve();

        const [probe1Result, probe2Result] = await Promise.all([probe1, probe2]);
        expect(probe1Result).toBe(false);
        expect(probe2Result).toBe(true);
        expect(runViewCalls).toBe(2);
        expect(await SearchEngineBase.Instance.HasActiveAgentScopes('agent-1', 'PreExecution', userAdmin, provider)).toBe(true);
    });

    it('isolates in-flight probes between row-level-filtered callers and exempt callers', async () => {
        const userRestricted = MakeUser('22222222-2222-4222-8222-222222222222', ['Viewer']);
        const userAdmin = MakeUser('33333333-3333-4333-8333-333333333333', ['Admin']);

        const restrictedGate = createDeferred<void>();
        const restrictedStarted = createDeferred<void>();
        let runViewCalls = 0;

        const provider = {
            EntityByName: (name: string) =>
                name === 'MJ: AI Agent Search Scopes'
                    ? {
                          Name: name,
                          UserExemptFromRowLevelSecurity: (user?: UserInfo) => user?.ID === userAdmin.ID,
                      }
                    : undefined,
            RunView: async (_params: RunViewParams, contextUser?: UserInfo): Promise<RunViewResult<unknown>> => {
                runViewCalls++;
                const isAdmin = contextUser?.ID === userAdmin.ID;
                if (!isAdmin) {
                    restrictedStarted.resolve();
                    await restrictedGate.promise;
                }
                const rows = isAdmin
                    ? [{ AgentID: 'agent-1', Status: 'Active', Phase: 'PreExecution', StartAt: null, EndAt: null }]
                    : [];
                return { Success: true, ErrorMessage: '', Results: rows } as unknown as RunViewResult<unknown>;
            },
        } as unknown as IMetadataProvider;

        const restrictedProbe = SearchEngineBase.Instance.HasActiveAgentScopes('agent-1', 'PreExecution', userRestricted, provider);
        await restrictedStarted.promise;

        const adminProbe = SearchEngineBase.Instance.HasActiveAgentScopes('agent-1', 'PreExecution', userAdmin, provider);
        await Promise.resolve();
        restrictedGate.resolve();

        const [restrictedResult, adminResult] = await Promise.all([restrictedProbe, adminProbe]);
        expect(restrictedResult).toBe(false);
        expect(adminResult).toBe(true);
        expect(runViewCalls).toBe(2);
    });

    it('isolates in-flight probes between two different row-level-filtered callers', async () => {
        const userA = MakeUser('44444444-4444-4444-8444-444444444444', ['Viewer']);
        const userB = MakeUser('55555555-5555-4555-8555-555555555555', ['Viewer']);

        const userAGate = createDeferred<void>();
        const userAStarted = createDeferred<void>();
        let runViewCalls = 0;

        const provider = {
            EntityByName: (name: string) =>
                name === 'MJ: AI Agent Search Scopes'
                    ? {
                          Name: name,
                          UserExemptFromRowLevelSecurity: () => false,
                      }
                    : undefined,
            RunView: async (_params: RunViewParams, contextUser?: UserInfo): Promise<RunViewResult<unknown>> => {
                runViewCalls++;
                const isUserB = contextUser?.ID === userB.ID;
                if (!isUserB) {
                    userAStarted.resolve();
                    await userAGate.promise;
                }
                const rows = isUserB
                    ? [{ AgentID: 'agent-1', Status: 'Active', Phase: 'PreExecution', StartAt: null, EndAt: null }]
                    : [];
                return { Success: true, ErrorMessage: '', Results: rows } as unknown as RunViewResult<unknown>;
            },
        } as unknown as IMetadataProvider;

        const probeA = SearchEngineBase.Instance.HasActiveAgentScopes('agent-1', 'PreExecution', userA, provider);
        await userAStarted.promise;

        const probeB = SearchEngineBase.Instance.HasActiveAgentScopes('agent-1', 'PreExecution', userB, provider);
        await Promise.resolve();
        userAGate.resolve();

        const [resultA, resultB] = await Promise.all([probeA, probeB]);
        expect(resultA).toBe(false);
        expect(resultB).toBe(true);
        expect(runViewCalls).toBe(2);
    });
});
