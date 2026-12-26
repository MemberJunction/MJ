import { describe, it, expect, beforeEach, vi } from 'vitest';
import { GetGlobalObjectStore } from '@memberjunction/global';
import { CacheCategory, LocalCacheManager } from '../generic/localCacheManager';
import { CompositeKey } from '../generic/compositeKey';
import { RunViewParams } from '../views/runView';
import { MockCacheStorageProvider } from './mocks/MockCacheStorageProvider';

const ENTITY = 'Widgets';
const slot = (filter: string) => `${ENTITY}|${filter}|_|-1|0|_|_`;
const A = slot('_');
const B = slot('B');
const C = slot('C');
const PARAMS = { EntityName: ENTITY } as RunViewParams;
const T1 = '2026-01-01T00:00:00.000Z';
const T2 = '2026-01-02T00:00:00.000Z';

type EvictionInternals = {
    evict(targetBytes: number): Promise<void>;
    enforcePerEntityMemoryLimit(entityName: string, incomingSizeBytes: number): Promise<void>;
    runEvictionSweep(): Promise<void>;
};

function deferred(): { promise: Promise<void>; resolve: () => void } {
    let resolve!: () => void;
    const promise = new Promise<void>(r => { resolve = r; });
    return { promise, resolve };
}

describe('LocalCacheManager clears and evictions that overlap other slot work', () => {
    let manager: LocalCacheManager;
    let storage: MockCacheStorageProvider;

    beforeEach(async () => {
        vi.restoreAllMocks();
        delete GetGlobalObjectStore()['___SINGLETON__LocalCacheManager'];
        manager = LocalCacheManager.Instance;
        storage = new MockCacheStorageProvider();
        await manager.Initialize(storage);
    });

    const isRegistered = (key: string) => manager.GetAllEntries().some(e => e.key === key);

    /** Starts `removal` and holds it at the storage removal of slot A while `work` runs. */
    async function duringRemovalOfA(removal: () => Promise<unknown>, work: () => Promise<void>): Promise<void> {
        const removing = deferred();
        const release = deferred();
        const originalRemove = storage.Remove.bind(storage);
        vi.spyOn(storage, 'Remove').mockImplementation(async (k: string, c?: string) => {
            await originalRemove(k, c);
            if (k === A) {
                removing.resolve();
                await release.promise;
            }
        });
        const running = removal();
        await removing.promise;
        await work();
        release.resolve();
        await running;
        vi.restoreAllMocks();
    }

    const duringClearAll = (work: () => Promise<void>) => duringRemovalOfA(() => manager.ClearAll(), work);

    describe('ClearAll', () => {
        beforeEach(() => manager.SetRunViewResult(A, PARAMS, [{ ID: '1' }], T1));

        it('keeps a slot stored while it runs registered and reachable by entity invalidation', async () => {
            await duringClearAll(() => manager.SetRunViewResult(B, PARAMS, [{ ID: '1' }], T1));
            expect(isRegistered(A)).toBe(false);
            expect(isRegistered(B)).toBe(true);

            await manager.SetRunViewResult(C, PARAMS, [{ ID: '1' }], T1);
            await manager.InvalidateEntityCaches(ENTITY);

            expect(await manager.GetRunViewResult(B)).toBeNull();
        });

        it('keeps the registry entry of a slot stored again while its old copy is removed', async () => {
            await duringClearAll(() => manager.SetRunViewResult(A, PARAMS, [{ ID: '2' }], T2));

            expect((await manager.GetRunViewResult(A))?.results).toEqual([{ ID: '2' }]);
            expect(isRegistered(A)).toBe(true);
        });

        it('clears both the data and the registry entry of a slot stored again before its turn', async () => {
            await manager.SetRunViewResult(B, PARAMS, [{ ID: '1' }], T1);
            await duringClearAll(() => manager.SetRunViewResult(B, PARAMS, [{ ID: '2' }], T2));

            expect(await manager.GetRunViewResult(B)).toBeNull();
            expect(isRegistered(B)).toBe(false);
        });
    });

    it('ClearByType keeps the registry entry of a slot stored again while its old copy is removed', async () => {
        await manager.SetRunViewResult(A, PARAMS, [{ ID: '1' }], T1);
        await duringRemovalOfA(() => manager.ClearByType('runview'), () => manager.SetRunViewResult(A, PARAMS, [{ ID: '2' }], T2));

        expect((await manager.GetRunViewResult(A))?.results).toEqual([{ ID: '2' }]);
        expect(isRegistered(A)).toBe(true);
    });

    describe('eviction', () => {
        const ttlMs = 60_000;

        /** Runs the sweep as if the slot's expiry has passed. */
        function sweepAfterExpiry(m: EvictionInternals): Promise<void> {
            const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2 * ttlMs);
            const sweep = m.runEvictionSweep();
            clock.mockRestore();
            return sweep;
        }

        const evictions: Array<[string, (m: EvictionInternals) => Promise<void>]> = [
            ['the global budget eviction', m => m.evict(1)],
            ['the per-entity limit', m => m.enforcePerEntityMemoryLimit(ENTITY, Number.MAX_SAFE_INTEGER)],
            ['the expiry sweep', sweepAfterExpiry],
        ];

        it.each(evictions)('%s skips a slot that is being rewritten, without waiting for it', async (_name, runEviction) => {
            await manager.SetRunViewResult(A, PARAMS, [{ ID: '1', Name: 'V1' }], T1, undefined, undefined, undefined, ttlMs);
            const reading = deferred();
            const release = deferred();
            const originalGet = storage.GetItem.bind(storage);
            vi.spyOn(storage, 'GetItem').mockImplementation(async (k: string, c?: string) => {
                const value = await originalGet(k, c);
                if (k === A && c === CacheCategory.RunViewCache) {
                    reading.resolve();
                    await release.promise;
                }
                return value;
            });
            const key = new CompositeKey();
            key.KeyValuePairs = [{ FieldName: 'ID', Value: '1' }];
            const rewrite = manager.ApplyRowChanges(A, [{ Key: key, Row: { ID: '1', Name: 'V2', __mj_UpdatedAt: T2 } }], T2);
            await reading.promise;

            const eviction = runEviction(manager as unknown as EvictionInternals).then(() => 'finished');
            const outcome = await Promise.race([eviction, new Promise(r => setTimeout(() => r('waiting'), 100))]);
            release.resolve();
            await Promise.all([rewrite, eviction]);

            expect(outcome).toBe('finished');
            expect(isRegistered(A)).toBe(true);
        });

        it.each(evictions)('%s keeps the registry entry of a slot stored again while its old copy is removed', async (_name, runEviction) => {
            await manager.SetRunViewResult(A, PARAMS, [{ ID: '1' }], T1, undefined, undefined, undefined, ttlMs);
            await duringRemovalOfA(
                () => runEviction(manager as unknown as EvictionInternals),
                () => manager.SetRunViewResult(A, PARAMS, [{ ID: '2' }], T2)
            );

            expect((await manager.GetRunViewResult(A))?.results).toEqual([{ ID: '2' }]);
            expect(isRegistered(A)).toBe(true);
        });
    });
});
