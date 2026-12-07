import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { BaseEnginePropertyConfig, IMetadataProvider, ProviderType, RunViewParams, UserInfo } from '@memberjunction/core';

const state = vi.hoisted(() => ({
    providerType: 'Database' as ProviderType,
    currentUser: { ID: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA' } as { ID: string } | undefined,
    loadCalls: [] as Array<{ configs: Partial<BaseEnginePropertyConfig>[] }>,
    runViewsCalls: [] as Array<{ params: RunViewParams[]; user: UserInfo | undefined }>,
    runViewCalls: [] as Array<{ params: RunViewParams; user: UserInfo | undefined }>,
    runViewsResponses: [] as Array<{ Success: boolean; Results: unknown[]; ErrorMessage?: string }>,
    runViewResponse: { Success: true, Results: [] as unknown[], ErrorMessage: '' },
}));

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return {
        ...actual,
        RegisterClass: () => (target: object) => target,
        MJGlobal: { Instance: { GetGlobalObjectStore: () => ({}) } },
    };
});

vi.mock('@memberjunction/core', () => ({
    BaseEngine: class MockBaseEngine {
        private _loaded = false;
        get Loaded(): boolean {
            return this._loaded;
        }
        static getInstance<T>(): T {
            const ctor = this as unknown as { _testInstance?: T; new (): T };
            if (!ctor._testInstance) {
                ctor._testInstance = new ctor();
            }
            return ctor._testInstance;
        }
        get ProviderToUse() {
            return {
                ProviderType: state.providerType,
                CurrentUser: state.currentUser,
            };
        }
        protected SetProvider(): void {}
        protected emitPropertyChange(): void {}
        protected GetConfigData<E>(name: string): E[] {
            return ((this as unknown as Record<string, unknown>)[name] as E[]) ?? [];
        }
        IsPropertyPermissionConstrained(): boolean {
            return false;
        }
        async Load(configs: Partial<BaseEnginePropertyConfig>[]): Promise<void> {
            state.loadCalls.push({ configs });
            this._loaded = true;
        }
    },
    BaseEntity: class {},
    PermissionConstrainedError: class extends Error {},
    LogError: vi.fn(),
    RunView: {
        FromMetadataProvider: () => ({
            RunViews: async (params: RunViewParams[], user?: UserInfo) => {
                state.runViewsCalls.push({ params, user });
                return state.runViewsResponses;
            },
            RunView: async (params: RunViewParams, user?: UserInfo) => {
                state.runViewCalls.push({ params, user });
                return state.runViewResponse;
            },
        }),
    },
}));

vi.mock('../generated/entity_subclasses', () => ({
    MJUserRoutineEntity: class {},
    MJUserRoutineRecipientEntity: class {},
    MJUserRoutineRunEntity: class {},
}));

import { UserRoutineEngine } from '../engines/UserRoutineEngine';

const USER_A = { ID: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA' } as UserInfo;
const USER_B = { ID: 'BBBBBBBB-BBBB-4BBB-8BBB-BBBBBBBBBBBB' } as UserInfo;

function createFreshEngine(): UserRoutineEngine {
    const Ctor = UserRoutineEngine as unknown as { new (): UserRoutineEngine };
    return new Ctor();
}

describe('UserRoutineEngine — per-user server isolation and client loading', () => {
    beforeEach(() => {
        state.providerType = 'Database';
        state.currentUser = { ID: USER_A.ID };
        state.loadCalls = [];
        state.runViewsCalls = [];
        state.runViewCalls = [];
        state.runViewsResponses = [];
        state.runViewResponse = { Success: true, Results: [], ErrorMessage: '' };
    });

    it('never loads routines, recipients, or runs into shared BaseEngine memory on server Database providers', async () => {
        state.providerType = 'Database';
        const engine = createFreshEngine();

        await engine.Config(false, USER_A);

        expect(state.loadCalls).toHaveLength(0);
        expect(state.runViewsCalls).toHaveLength(0);
        expect(engine.Routines).toEqual([]);
        expect(engine.Recipients).toEqual([]);
        expect(engine.RecentRuns).toEqual([]);
        expect(engine.LoadedForUserId).toBeNull();
    });

    it('loads routines, recipients, and runs per-user via batched RunViews on client Network providers', async () => {
        state.providerType = 'Network';
        state.runViewsResponses = [
            { Success: true, Results: [{ ID: 'R1', UserID: USER_A.ID, Name: 'Morning Brief' }] },
            { Success: true, Results: [{ ID: 'REC1', RoutineID: 'R1', Sequence: 1 }] },
            { Success: true, Results: [{ ID: 'RUN1', RoutineID: 'R1', StartedAt: '2026-12-07T08:00:00Z' }] },
        ];
        const engine = createFreshEngine();

        await engine.Config(false, USER_A);

        expect(state.loadCalls).toHaveLength(1);
        expect(state.loadCalls[0].configs).toEqual([]);
        expect(state.runViewsCalls).toHaveLength(1);
        expect(state.runViewsCalls[0].params.map((p) => p.EntityName)).toEqual([
            'MJ: User Routines',
            'MJ: User Routine Recipients',
            'MJ: User Routine Runs',
        ]);
        expect(state.runViewsCalls[0].params[0].ExtraFilter).toBe(`UserID='${USER_A.ID}'`);
        expect(engine.Routines.map((r) => r.ID)).toEqual(['R1']);
        expect(engine.Recipients.map((r) => r.ID)).toEqual(['REC1']);
        expect(engine.RecentRuns.map((r) => r.ID)).toEqual(['RUN1']);
    });

    it('loads per-user routines via LoadRoutinesForUser with explicit contextUser on server', async () => {
        state.providerType = 'Database';
        state.runViewResponse = {
            Success: true,
            Results: [{ ID: 'R-B', UserID: USER_B.ID, Name: 'User B Routine' }],
            ErrorMessage: '',
        };
        const engine = createFreshEngine();

        const rows = await engine.LoadRoutinesForUser(USER_B, { ProviderType: 'Database' } as IMetadataProvider);

        expect(rows.map((r) => r.ID)).toEqual(['R-B']);
        expect(state.runViewCalls).toHaveLength(1);
        expect(state.runViewCalls[0].params.EntityName).toBe('MJ: User Routines');
        expect(state.runViewCalls[0].params.ExtraFilter).toBe(`UserID='${USER_B.ID}'`);
        expect(state.runViewCalls[0].user).toBe(USER_B);
    });

    it('refreshes client routines on real GraphQLDataProvider remote-invalidate event shape (top-level event.entityName)', async () => {
        state.providerType = 'Network';
        state.currentUser = { ID: 'other-current-user' };
        state.runViewsResponses = [
            { Success: true, Results: [{ ID: 'R1', UserID: USER_A.ID, Name: 'Old' }] },
            { Success: true, Results: [] },
            { Success: true, Results: [] },
        ];
        const engine = createFreshEngine();
        await engine.Config(false, USER_A);

        state.runViewResponse = {
            Success: true,
            Results: [
                { ID: 'R1', UserID: USER_A.ID, Name: 'Old' },
                { ID: 'R2', UserID: USER_A.ID, Name: 'New' },
            ],
            ErrorMessage: '',
        };

        const handler = (engine as unknown as {
            HandleIndividualBaseEntityEvent: (ev: Record<string, unknown>) => Promise<boolean>;
        }).HandleIndividualBaseEntityEvent.bind(engine);
        await handler({
            type: 'remote-invalidate',
            entityName: 'MJ: User Routines',
            payload: { cacheKey: 'xyz', action: 'saved' },
        });

        expect(state.runViewCalls).toHaveLength(1);
        expect(state.runViewCalls[0].params.EntityName).toBe('MJ: User Routines');
        expect(state.runViewCalls[0].user).toBe(USER_A);
        // Routines getter sorts alphabetically by Name ('New' before 'Old')
        expect(engine.Routines.map((r) => r.ID)).toEqual(['R2', 'R1']);
    });

    it('does NOT pin _loadedForUserId on partial RunViews failure and clears prior user arrays on user switch', async () => {
        state.providerType = 'Network';
        state.runViewsResponses = [
            { Success: true, Results: [{ ID: 'R-A', UserID: USER_A.ID }] },
            { Success: false, Results: [], ErrorMessage: 'timeout' },
            { Success: true, Results: [] },
        ];
        const engine = createFreshEngine();

        await engine.Config(false, USER_A);
        expect(engine.LoadedForUserId).toBeNull();

        // Retry succeeds and pins USER_A
        state.runViewsResponses = [
            { Success: true, Results: [{ ID: 'R-A', UserID: USER_A.ID }] },
            { Success: true, Results: [{ ID: 'REC-A', RoutineID: 'R-A', Sequence: 1 }] },
            { Success: true, Results: [] },
        ];
        await engine.Config(false, USER_A);
        expect(state.runViewsCalls).toHaveLength(2);
        expect(engine.LoadedForUserId).toBe(USER_A.ID);

        // User switch with failing routines query clears USER_A's routines and does not pin USER_B
        state.runViewsResponses = [
            { Success: false, Results: [], ErrorMessage: 'network error' },
            { Success: true, Results: [] },
            { Success: true, Results: [] },
        ];
        await engine.Config(false, USER_B);
        expect(engine.Routines).toEqual([]);
        expect(engine.LoadedForUserId).toBeNull();
    });
});
