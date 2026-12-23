import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
    ClearAllDataHooks,
    InMemoryLocalStorageProvider,
    LocalCacheManager,
    ProviderBase,
    ProviderConfigDataBase,
    ProviderType,
    QueryExecutionSpec,
    RegisterDataHook,
    RunQueryParams,
    RunQueryResult,
    RunViewParams,
    RunViewResult,
    RunWithConcurrency,
    UserInfo,
    type QueryCacheAuthorization,
} from '../index';

function makeUser(id: string): UserInfo {
    return new UserInfo(undefined, {
        ID: id,
        Name: id,
        Email: `${id}@example.com`,
        IsActive: true,
        Type: 'User',
        UserRoles: [],
    });
}

class HookTestProvider extends ProviderBase {
    public InternalCalls: RunQueryParams[] = [];
    public InternalSpecCalls: QueryExecutionSpec[] = [];

    public get ProviderType(): ProviderType {
        return ProviderType.Database;
    }

    public get CurrentUser(): UserInfo {
        return makeUser('default-user');
    }

    protected override ResolveQueryCacheAuthorization(params: RunQueryParams): QueryCacheAuthorization {
        return {
            resolvable: true,
            authorized: true,
            queryId: params.QueryID ?? 'q-1',
            queryName: params.QueryName ?? 'TestQuery',
            categoryPath: params.CategoryPath ?? '',
        };
    }

    protected override async InternalRunQuery(params: RunQueryParams): Promise<RunQueryResult> {
        this.InternalCalls.push({
            ...params,
            Parameters: params.Parameters ? { ...params.Parameters } : undefined,
            ServerParameters: params.ServerParameters ? { ...params.ServerParameters } : undefined,
        });
        const tenant = params.ServerParameters?.TenantID ?? 'none';
        return {
            Success: true,
            QueryID: params.QueryID ?? 'q-1',
            QueryName: params.QueryName ?? 'TestQuery',
            Results: [{ Tenant: tenant, Value: 42 }],
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 1,
            ErrorMessage: '',
        };
    }

    protected override async InternalRunQueries(params: RunQueryParams[]): Promise<RunQueryResult[]> {
        return Promise.all(params.map(p => this.InternalRunQuery(p)));
    }

    protected override async InternalExecuteQueryFromSpec(spec: QueryExecutionSpec): Promise<RunQueryResult> {
        this.InternalSpecCalls.push({
            ...spec,
            Parameters: spec.Parameters ? { ...spec.Parameters } : undefined,
        });
        return {
            Success: true,
            QueryID: '',
            QueryName: 'SpecQuery',
            Results: [{ Injected: spec.Parameters?.Injected ?? 'no' }],
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 1,
            ErrorMessage: '',
        };
    }

    protected override async InternalRunView<T = Record<string, unknown>>(_params: RunViewParams): Promise<RunViewResult<T>> {
        return { Success: true, Results: [], UserViewRunID: '', RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '' };
    }

    protected override async InternalRunViews<T = Record<string, unknown>>(params: RunViewParams[]): Promise<RunViewResult<T>[]> {
        return params.map(() => ({ Success: true, Results: [], UserViewRunID: '', RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '' }));
    }

    protected override async RefreshMetadata(): Promise<boolean> {
        return true;
    }

    public override async Config(_data: ProviderConfigDataBase): Promise<boolean> {
        return true;
    }
}

describe('RunWithConcurrency', () => {
    it('returns empty array for empty task list', async () => {
        const result = await RunWithConcurrency([], 5);
        expect(result).toEqual([]);
    });

    it('caps concurrent in-flight tasks and preserves input order', async () => {
        let inFlight = 0;
        let peakInFlight = 0;
        const count = 12;
        const tasks = Array.from({ length: count }, (_, idx) => async () => {
            inFlight++;
            peakInFlight = Math.max(peakInFlight, inFlight);
            // Reverse delay so later items finish faster than earlier items
            await new Promise(resolve => setTimeout(resolve, (count - idx) * 2));
            inFlight--;
            return `item-${idx}`;
        });

        const results = await RunWithConcurrency(tasks, 3);
        expect(peakInFlight).toBe(3);
        expect(results).toEqual(Array.from({ length: count }, (_, idx) => `item-${idx}`));
    });

    it('clamps non-positive and NaN concurrency to 1 (sequential)', async () => {
        for (const badLimit of [0, -4, Number.NaN]) {
            let inFlight = 0;
            let peak = 0;
            const tasks = [1, 2, 3].map(n => async () => {
                inFlight++;
                peak = Math.max(peak, inFlight);
                await new Promise(resolve => setTimeout(resolve, 2));
                inFlight--;
                return n;
            });
            const res = await RunWithConcurrency(tasks, badLimit);
            expect(peak).toBe(1);
            expect(res).toEqual([1, 2, 3]);
        }
    });

    it('supports Infinity concurrency by running all tasks simultaneously', async () => {
        let inFlight = 0;
        let peak = 0;
        const tasks = [1, 2, 3, 4].map(n => async () => {
            inFlight++;
            peak = Math.max(peak, inFlight);
            await new Promise(resolve => setTimeout(resolve, 5));
            inFlight--;
            return n * 10;
        });
        const res = await RunWithConcurrency(tasks, Infinity);
        expect(peak).toBe(4);
        expect(res).toEqual([10, 20, 30, 40]);
    });

    it('stops starting queued tasks on error and rejects with the first error', async () => {
        const started: number[] = [];
        const tasks = Array.from({ length: 8 }, (_, idx) => async () => {
            started.push(idx);
            await new Promise(resolve => setTimeout(resolve, 2));
            if (idx === 1) {
                throw new Error('boom-1');
            }
            return idx;
        });

        await expect(RunWithConcurrency(tasks, 2)).rejects.toThrow('boom-1');
        // With concurrency 2, tasks 0 and 1 start; task 1 fails so tasks 3..7 must never start
        expect(started.length).toBeLessThan(8);
    });
});

describe('ProviderBase PreRunQuery and PostRunQuery data hooks', () => {
    let provider: HookTestProvider;

    beforeEach(async () => {
        ClearAllDataHooks();
        provider = new HookTestProvider();
        await LocalCacheManager.Instance.Initialize(new InMemoryLocalStorageProvider());
        await LocalCacheManager.Instance.ClearAll();
    });

    afterEach(async () => {
        ClearAllDataHooks();
        await LocalCacheManager.Instance.ClearAll();
    });

    it('runs PreRunQuery before CacheLocal lookup so ServerParameters isolate cache entries', async () => {
        let currentTenant = 'tenant-A';
        RegisterDataHook('PreRunQuery', (params) => ({
            ...params,
            ServerParameters: { ...(params.ServerParameters ?? {}), TenantID: currentTenant },
        }));

        const user = makeUser('u-1');
        const first = await provider.RunQuery({ QueryID: 'q-1', CacheLocal: true }, user);
        expect(first.Success).toBe(true);
        expect(first.Results).toEqual([{ Tenant: 'tenant-A', Value: 42 }]);
        expect(provider.InternalCalls).toHaveLength(1);

        // Same tenant hits local cache
        const cached = await provider.RunQuery({ QueryID: 'q-1', CacheLocal: true }, user);
        expect(cached.CacheHit).toBe(true);
        expect(cached.Results).toEqual([{ Tenant: 'tenant-A', Value: 42 }]);
        expect(provider.InternalCalls).toHaveLength(1);

        // Different tenant stamped by PreRunQuery misses cache and gets isolated result
        currentTenant = 'tenant-B';
        const second = await provider.RunQuery({ QueryID: 'q-1', CacheLocal: true }, user);
        expect(second.CacheHit).not.toBe(true);
        expect(second.Results).toEqual([{ Tenant: 'tenant-B', Value: 42 }]);
        expect(provider.InternalCalls).toHaveLength(2);
    });

    it('runs PostRunQuery on both cache miss and cache hit without mutating cached rows', async () => {
        let postHookCalls = 0;
        let currentTag = 'pass-1';
        RegisterDataHook('PostRunQuery', (_params, result) => {
            postHookCalls++;
            return {
                ...result,
                Results: result.Results.map(row => ({
                    ...(row as Record<string, unknown>),
                    HookTag: currentTag,
                })),
            };
        });

        const userA = makeUser('user-A');

        const missResult = await provider.RunQuery({ QueryID: 'q-cache', CacheLocal: true }, userA);
        expect(missResult.Results).toEqual([{ Tenant: 'none', Value: 42, HookTag: 'pass-1' }]);
        expect(postHookCalls).toBe(1);

        currentTag = 'pass-2';
        const hitResult = await provider.RunQuery({ QueryID: 'q-cache', CacheLocal: true }, userA);
        expect(hitResult.CacheHit).toBe(true);
        expect(hitResult.Results).toEqual([{ Tenant: 'none', Value: 42, HookTag: 'pass-2' }]);
        expect(postHookCalls).toBe(2);
        expect(provider.InternalCalls).toHaveLength(1);
    });

    it('aborts RunQuery when PreRunQuery throws without calling InternalRunQuery', async () => {
        RegisterDataHook('PreRunQuery', () => {
            throw new Error('Tenant context missing');
        });

        const user = makeUser('u-err');
        await expect(provider.RunQuery({ QueryID: 'q-deny' }, user)).rejects.toThrow('Tenant context missing');
        expect(provider.InternalCalls).toHaveLength(0);
    });

    it('runs PreRunQuery and PostRunQuery for every item in RunQueries', async () => {
        RegisterDataHook('PreRunQuery', (params) => ({
            ...params,
            ServerParameters: { TenantID: 'org-42' },
        }));
        RegisterDataHook('PostRunQuery', (_params, result) => ({
            ...result,
            Results: result.Results.map(r => ({ ...(r as Record<string, unknown>), Hooked: true })),
        }));

        const user = makeUser('u-batch');
        const batch = await provider.RunQueries(
            [
                { QueryID: 'q-1' },
                { QueryID: 'q-2' },
            ],
            user,
        );

        expect(batch).toHaveLength(2);
        expect(batch[0].Results).toEqual([{ Tenant: 'org-42', Value: 42, Hooked: true }]);
        expect(batch[1].Results).toEqual([{ Tenant: 'org-42', Value: 42, Hooked: true }]);
        expect(provider.InternalCalls).toHaveLength(2);
        expect(provider.InternalCalls[0].ServerParameters).toEqual({ TenantID: 'org-42' });
        expect(provider.InternalCalls[1].ServerParameters).toEqual({ TenantID: 'org-42' });
    });

    it('runs PreRunQuery and PostRunQuery on ExecuteQueryFromSpec', async () => {
        RegisterDataHook('PreRunQuery', (params) => ({
            ...params,
            Parameters: { ...(params.Parameters ?? {}), Injected: 'yes' },
        }));
        RegisterDataHook('PostRunQuery', (_params, result) => ({
            ...result,
            Results: result.Results.map(r => ({ ...(r as Record<string, unknown>), SpecHooked: true })),
        }));

        const user = makeUser('u-spec');
        const res = await provider.ExecuteQueryFromSpec({ SQL: 'SELECT 1' }, user);
        expect(provider.InternalSpecCalls).toHaveLength(1);
        expect(res.Results).toEqual([{ Injected: 'yes', SpecHooked: true }]);
    });

    it('still runs PreRunQuery and PostRunQuery when the same RunQueryParams object is reused across calls', async () => {
        let preCalls = 0;
        let postCalls = 0;
        RegisterDataHook('PreRunQuery', (params, user) => {
            preCalls++;
            return {
                ...params,
                ServerParameters: { TenantID: `tenant-for-${user?.ID ?? 'none'}` },
            };
        });
        RegisterDataHook('PostRunQuery', (_params, result, user) => {
            postCalls++;
            return {
                ...result,
                Results: result.Results.map(r => ({ ...(r as Record<string, unknown>), SeenBy: user?.ID })),
            };
        });

        // Caller reuses the exact same RunQueryParams object across two calls for different users
        const sharedParams: RunQueryParams = { QueryID: 'q-reused' };
        const userA = makeUser('user-A');
        const userB = makeUser('user-B');

        const first = await provider.RunQuery(sharedParams, userA);
        const second = await provider.RunQuery(sharedParams, userB);

        expect(preCalls).toBe(2);
        expect(postCalls).toBe(2);
        expect(first.Results).toEqual([{ Tenant: 'tenant-for-user-A', Value: 42, SeenBy: 'user-A' }]);
        expect(second.Results).toEqual([{ Tenant: 'tenant-for-user-B', Value: 42, SeenBy: 'user-B' }]);
        // Caller's object must not be mutated or marked as already-hooked
        expect(sharedParams.ServerParameters).toBeUndefined();
        const isHooked = (provider as unknown as {
            IsPreRunQueryHookApplied: (p: RunQueryParams) => boolean;
            RunPreRunQueryHooks: (p: RunQueryParams, u?: UserInfo) => Promise<RunQueryParams>;
        });
        expect(isHooked.IsPreRunQueryHookApplied(sharedParams)).toBe(false);

        // Even if a returned hooked object is passed to IsPreRunQueryHookApplied twice, the mark is one-shot
        const hookedOnce = await isHooked.RunPreRunQueryHooks(sharedParams, userA);
        expect(hookedOnce).not.toBe(sharedParams);
        expect(isHooked.IsPreRunQueryHookApplied(sharedParams)).toBe(false);
        expect(isHooked.IsPreRunQueryHookApplied(hookedOnce)).toBe(true);
        expect(isHooked.IsPreRunQueryHookApplied(hookedOnce)).toBe(false);
    });

    it('turns a throwing PreRunQuery hook into a per-item failure in RunQueries without aborting sibling items', async () => {
        const postSeenIds: string[] = [];
        RegisterDataHook('PreRunQuery', (params) => {
            if (params.SQL) {
                throw new Error('Ad-hoc SQL refused by hook');
            }
            return { ...params, ServerParameters: { TenantID: 'org-99' } };
        });
        RegisterDataHook('PostRunQuery', (params, result) => {
            postSeenIds.push(params.QueryID ?? '');
            return {
                ...result,
                Results: result.Results.map(r => ({ ...(r as Record<string, unknown>), Hooked: true })),
            };
        });

        const user = makeUser('u-batch-err');
        const mixed = await provider.RunQueries(
            [
                { QueryID: 'q-ok-0' },
                { QueryID: 'q-bad-1', QueryName: 'AdHoc', SQL: 'SELECT 1' },
                { QueryID: 'q-ok-2' },
            ],
            user,
        );

        expect(mixed).toHaveLength(3);
        expect(mixed[0].Success).toBe(true);
        expect(mixed[0].Results).toEqual([{ Tenant: 'org-99', Value: 42, Hooked: true }]);
        expect(mixed[1].Success).toBe(false);
        expect(mixed[1].QueryID).toBe('q-bad-1');
        expect(mixed[1].QueryName).toBe('AdHoc');
        expect(mixed[1].ErrorMessage).toBe('Ad-hoc SQL refused by hook');
        expect(mixed[1].Results).toEqual([]);
        expect(mixed[2].Success).toBe(true);
        expect(mixed[2].Results).toEqual([{ Tenant: 'org-99', Value: 42, Hooked: true }]);
        expect(provider.InternalCalls.map(p => p.QueryID)).toEqual(['q-ok-0', 'q-ok-2']);
        expect(postSeenIds).toEqual(['q-ok-0', 'q-ok-2']);

        // When every item is refused, InternalRunQueries is never called
        provider.InternalCalls.length = 0;
        const allRefused = await provider.RunQueries([{ SQL: 'SELECT 1' }, { SQL: 'SELECT 2' }], user);
        expect(allRefused).toHaveLength(2);
        expect(allRefused.every(r => !r.Success && r.ErrorMessage === 'Ad-hoc SQL refused by hook')).toBe(true);
        expect(provider.InternalCalls).toHaveLength(0);
    });
});
