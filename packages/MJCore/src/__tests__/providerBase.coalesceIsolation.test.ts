/**
 * One caller's failure must never reach another caller that only shared its coalesce window (MJ#6278).
 *
 * The client coalescer merges concurrent RunViews calls from unrelated components into one batch.
 * When that merged batch threw — an unknown entity in PreRunViews, a transport error, a server
 * batch failure — every queued caller was rejected with that one error. On a Company form, MJ's
 * overview panel asking for a stale entity name made an unrelated Open App panel fail with
 * `Entity Employees not found in metadata`, an entity it never asked for.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { TelemetryManager } from '../generic/telemetryManager';
import { ProviderConfigDataBase, RunViewResult } from '../generic/interfaces';
import { TestMetadataProvider } from './mocks/TestMetadataProvider';
import { ProviderBase } from '../generic/providerBase';
import { RunViewParams } from '../views/runView';
import { ClearAllDataHooks, RegisterDataHook } from '../generic/dataHooks';
import { RunViewWithCacheCheckParams, RunViewsWithCacheCheckResponse } from '../generic/interfaces';
import { EntityInfo } from '../generic/entityInfo';
import { LocalCacheManager } from '../generic/localCacheManager';
import { MockCacheStorageProvider } from './mocks/MockCacheStorageProvider';
import { ClientSmartCacheTestProvider, ResetLocalCacheManager } from './mocks/ClientSmartCacheTestProvider';

/** The only entity the mock provider's metadata holds. */
const ENTITY = 'Test Entity 1';
/** A filter the provider below treats as a query the server cannot run. */
const POISON_FILTER = "Poison='yes'";

/**
 * Records every InternalRunViews batch. A batch that contains the poison filter throws as a whole,
 * the way a GraphQL request fails for the entire batch when one view in it is bad.
 */
class IsolationTestProvider extends TestMetadataProvider {
    public readonly Batches: RunViewParams[][] = [];
    public FailEveryBatch = false;
    /** When set, a batch of more than one view answers with one result too few. */
    public DropLastResult = false;
    /** When set, a batch holding the poison view answers with every view failed, not a throw. */
    public PoisonFailsEveryResult = false;
    /** When set, the view with this filter fails on its own and every other view succeeds. */
    public FailOnlyFilter: string | null = null;

    protected override async InternalRunViews<T>(params: RunViewParams[]): Promise<RunViewResult<T>[]> {
        this.Batches.push([...params]);
        if (this.FailEveryBatch) {
            throw new Error('network down');
        }
        if (this.DropLastResult && params.length > 1) {
            return params.slice(0, -1).map(p => okResult<T>(p));
        }
        if (this.FailOnlyFilter) {
            const failOnly = this.FailOnlyFilter;
            return params.map(p => p.ExtraFilter === failOnly ? failedResult<T>('this view failed on its own') : okResult<T>(p));
        }
        if (params.some(p => p.ExtraFilter === POISON_FILTER)) {
            if (this.PoisonFailsEveryResult) {
                // How MJServer's RunViews resolver answers a batch it could not run: every view
                // gets the same failure, instead of an error for the request.
                return params.map(() => failedResult<T>('Failed to execute views'));
            }
            throw new Error('server rejected the poison view');
        }
        return params.map(p => okResult<T>(p));
    }
}

function okResult<T>(p: RunViewParams): RunViewResult<T> {
    return {
        Success: true,
        Results: [{ Filter: p.ExtraFilter ?? '' }] as T[],
        RowCount: 1,
        TotalRowCount: 1,
        ExecutionTime: 1,
        ErrorMessage: '',
    };
}

function failedResult<T>(errorMessage: string): RunViewResult<T> {
    return { Success: false, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: errorMessage };
}

function view(extraFilter: string, entityName: string = ENTITY): RunViewParams {
    return { EntityName: entityName, ExtraFilter: extraFilter, ResultType: 'simple' };
}

describe('coalesced RunViews isolate each caller from the others\' failures (#6278)', () => {
    let provider: IsolationTestProvider;
    const testConfig = new ProviderConfigDataBase({}, '__mj', [], [], true);
    const previousCoalesce = ProviderBase.CoalesceWindowMs;
    const previousLinger = ProviderBase.DedupLingerMs;

    beforeEach(async () => {
        provider = new IsolationTestProvider();
        provider.setMockDelay(1);
        await provider.Config(testConfig);
        ProviderBase.CoalesceWindowMs = 20;
        ProviderBase.DedupLingerMs = 0;
    });

    afterEach(() => {
        ClearAllDataHooks();
        ProviderBase.CoalesceWindowMs = previousCoalesce;
        ProviderBase.DedupLingerMs = previousLinger;
    });

    it('an unknown entity fails only the caller that asked for it', async () => {
        const overviewPanel = provider.RunViews([view("Name='acme'", 'Employees')]);
        const openAppPanel = provider.RunViews([view("CompanyID='1'")]);

        const [overview, openApp] = await Promise.allSettled([overviewPanel, openAppPanel]);

        expect(overview.status).toBe('rejected');
        expect((overview as PromiseRejectedResult).reason.message).toContain('Entity Employees not found in metadata');
        expect(openApp.status).toBe('fulfilled');
        expect((openApp as PromiseFulfilledResult<RunViewResult[]>).value[0].Results).toEqual([{ Filter: "CompanyID='1'" }]);
    });

    it('a whole-batch failure from the transport fails only the caller whose view caused it', async () => {
        const good1 = provider.RunViews([view("A='1'"), view("A='2'")]);
        const bad = provider.RunViews([view(POISON_FILTER)]);
        const good2 = provider.RunViews([view("B='1'")]);

        const [r1, rBad, r2] = await Promise.allSettled([good1, bad, good2]);

        expect(rBad.status).toBe('rejected');
        expect((rBad as PromiseRejectedResult).reason.message).toBe('server rejected the poison view');
        expect((r1 as PromiseFulfilledResult<RunViewResult[]>).value.map(r => r.Results)).toEqual([
            [{ Filter: "A='1'" }],
            [{ Filter: "A='2'" }],
        ]);
        expect((r2 as PromiseFulfilledResult<RunViewResult[]>).value[0].Results).toEqual([{ Filter: "B='1'" }]);
    });

    it('a batch the server answers with every view failed fails only the caller whose view caused it', async () => {
        provider.PoisonFailsEveryResult = true;
        const good = provider.RunViews([view("A='1'")]);
        const bad = provider.RunViews([view(POISON_FILTER)]);

        const [rGood, rBad] = await Promise.all([good, bad]);

        expect(rGood[0].Success).toBe(true);
        expect(rGood[0].Results).toEqual([{ Filter: "A='1'" }]);
        expect(rBad[0].Success).toBe(false);
        expect(rBad[0].ErrorMessage).toBe('Failed to execute views');
    });

    it('a merged batch where some views fail on their own keeps each result: no re-run', async () => {
        const first = provider.RunViews([view("A='1'")]);
        const second = provider.RunViews([view("B='1'")]);
        provider.FailOnlyFilter = "B='1'";

        const [r1, r2] = await Promise.all([first, second]);

        expect(r1[0].Success).toBe(true);
        expect(r2[0].Success).toBe(false);
        expect(provider.Batches).toHaveLength(1);
    });

    it('a view shared by several callers still reaches all of them when a third caller fails', async () => {
        const shared = view("Shared='1'");
        const a = provider.RunViews([shared]);
        const b = provider.RunViews([shared, view("OnlyB='1'")]);
        const bad = provider.RunViews([view(POISON_FILTER)]);

        const [ra, rb, rBad] = await Promise.allSettled([a, b, bad]);

        expect(rBad.status).toBe('rejected');
        expect((ra as PromiseFulfilledResult<RunViewResult[]>).value[0].Results).toEqual([{ Filter: "Shared='1'" }]);
        expect((rb as PromiseFulfilledResult<RunViewResult[]>).value.map(r => r.Results)).toEqual([
            [{ Filter: "Shared='1'" }],
            [{ Filter: "OnlyB='1'" }],
        ]);
    });

    it('re-runs each caller once at most, then reports that caller\'s own error', async () => {
        provider.FailEveryBatch = true;
        const callers = [
            provider.RunViews([view("X='1'")]),
            provider.RunViews([view("X='2'")]),
            provider.RunViews([view("X='3'")]),
        ];

        const settled = await Promise.allSettled(callers);

        for (const outcome of settled) {
            expect(outcome.status).toBe('rejected');
            expect((outcome as PromiseRejectedResult).reason.message).toBe('network down');
        }
        // One merged attempt, then exactly one attempt per caller: never a retry loop.
        expect(provider.Batches).toHaveLength(1 + callers.length);
    });

    it('a caller alone in its window is not re-run: its batch already was its own', async () => {
        const lone = provider.RunViews([view(POISON_FILTER), view("Mine='1'")]);

        await expect(lone).rejects.toThrow('server rejected the poison view');
        expect(provider.Batches).toHaveLength(1);
    });

    it('a failed merged attempt leaves each caller\'s params as it sent them, so its own run matches a solo run', async () => {
        // A PreRunView hook that edits the params object in place. The pipeline edits params in
        // place too (platform SQL, binary fields, widened Fields). The merged attempt must work on
        // copies, or the caller's own run inherits the edits of a run that failed.
        RegisterDataHook('PreRunView', (params: RunViewParams) => {
            params.ExtraFilter = `${params.ExtraFilter} AND Hooked=1`;
            return params;
        });

        const solo = await provider.RunViews([view("Mine='1'")]);
        expect(solo[0].Results).toEqual([{ Filter: "Mine='1' AND Hooked=1" }]);

        const healthy = provider.RunViews([view("Mine='1'")]);
        const unknown = provider.RunViews([view("Name='acme'", 'Employees')]);
        const [rHealthy] = await Promise.allSettled([healthy, unknown]);

        expect(rHealthy.status).toBe('fulfilled');
        expect((rHealthy as PromiseFulfilledResult<RunViewResult[]>).value[0].Results).toEqual(solo[0].Results);
    });

    it('records a merged batch that cannot be routed back as a failure in telemetry, then serves each caller alone', async () => {
        const startSpy = vi.spyOn(TelemetryManager.Instance, 'StartEvent')
            .mockImplementation((category: string) => category === 'Coalesce' ? 'coalesce-event' : `event-${category}`);
        const endSpy = vi.spyOn(TelemetryManager.Instance, 'EndEvent').mockReturnValue(null);
        provider.DropLastResult = true;
        try {
            const a = provider.RunViews([view("A='1'")]);
            const b = provider.RunViews([view("B='1'")]);
            const [ra, rb] = await Promise.allSettled([a, b]);

            const coalesceEnds = endSpy.mock.calls.filter(([id]) => id === 'coalesce-event');
            expect(coalesceEnds).toHaveLength(1);
            expect(coalesceEnds[0][1]).toMatchObject({ success: false });
            expect((ra as PromiseFulfilledResult<RunViewResult[]>).value[0].Results).toEqual([{ Filter: "A='1'" }]);
            expect((rb as PromiseFulfilledResult<RunViewResult[]>).value[0].Results).toEqual([{ Filter: "B='1'" }]);
        } finally {
            startSpy.mockRestore();
            endSpy.mockRestore();
        }
    });
});

/**
 * The cache-check transport (CacheLocal views on a client) reports a batch it could not run as
 * `success: false`, and ProviderBase turns that into every view failed, with no throw. The merged
 * batch must still be re-run per caller.
 */
class FailingCacheCheckProvider extends ClientSmartCacheTestProvider {
    public override async RunViewsWithCacheCheck<T>(checkParams: RunViewWithCacheCheckParams[]): Promise<RunViewsWithCacheCheckResponse<T>> {
        if (checkParams.some(cp => cp.params.ExtraFilter === POISON_FILTER)) {
            this.receivedChecks.push(checkParams);
            return { success: false, results: [], errorMessage: 'cache check batch failed' };
        }
        return super.RunViewsWithCacheCheck<T>(checkParams);
    }
}

describe('coalesced CacheLocal views isolate each caller from a failed cache-check batch (#6278)', () => {
    const cacheable = { Name: 'Cacheable', AllowCaching: true, TrustServerCacheCompletely: true, Fields: [] } as unknown as EntityInfo;
    const previousCoalesce = ProviderBase.CoalesceWindowMs;
    const previousLinger = ProviderBase.DedupLingerMs;
    let provider: FailingCacheCheckProvider;

    beforeEach(async () => {
        ResetLocalCacheManager();
        await LocalCacheManager.Instance.Initialize(new MockCacheStorageProvider());
        provider = new FailingCacheCheckProvider({ Entity: cacheable, ServerRows: () => [{ ID: 'row-1', Name: 'Kept' }] });
        ProviderBase.CoalesceWindowMs = 20;
        ProviderBase.DedupLingerMs = 0;
    });

    afterEach(() => {
        ProviderBase.CoalesceWindowMs = previousCoalesce;
        ProviderBase.DedupLingerMs = previousLinger;
        ResetLocalCacheManager();
    });

    it('a healthy CacheLocal caller still gets its rows when another caller breaks the merged cache check', async () => {
        const cached = (extraFilter: string): RunViewParams => ({ EntityName: 'Cacheable', CacheLocal: true, ResultType: 'simple', ExtraFilter: extraFilter });
        const healthy = provider.RunViews([cached("Name='Kept'")]);
        const bad = provider.RunViews([cached(POISON_FILTER)]);

        const [rHealthy, rBad] = await Promise.all([healthy, bad]);

        expect(rHealthy[0].Success).toBe(true);
        expect(rHealthy[0].Results).toEqual([{ ID: 'row-1', Name: 'Kept' }]);
        expect(rBad[0].Success).toBe(false);
        // One merged check, then one check per caller.
        expect(provider.receivedChecks).toHaveLength(3);
    });
});
