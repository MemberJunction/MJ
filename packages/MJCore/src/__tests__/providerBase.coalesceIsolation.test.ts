/**
 * One caller's failure must never reach another caller that only shared its coalesce window (MJ#6278).
 *
 * The client coalescer merges concurrent RunViews calls from unrelated components into one batch.
 * When that merged batch threw — an unknown entity in PreRunViews, a transport error, a server
 * batch failure — every queued caller was rejected with that one error. On a Company form, MJ's
 * overview panel asking for a stale entity name made an unrelated Open App panel fail with
 * `Entity Employees not found in metadata`, an entity it never asked for.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { ProviderConfigDataBase, RunViewResult } from '../generic/interfaces';
import { TestMetadataProvider } from './mocks/TestMetadataProvider';
import { ProviderBase } from '../generic/providerBase';
import { RunViewParams } from '../views/runView';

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

    protected override async InternalRunViews<T>(params: RunViewParams[]): Promise<RunViewResult<T>[]> {
        this.Batches.push([...params]);
        if (this.FailEveryBatch) {
            throw new Error('network down');
        }
        if (params.some(p => p.ExtraFilter === POISON_FILTER)) {
            throw new Error('server rejected the poison view');
        }
        return params.map(p => ({
            Success: true,
            Results: [{ Filter: p.ExtraFilter ?? '' }] as T[],
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 1,
            ErrorMessage: '',
        }));
    }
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
});
