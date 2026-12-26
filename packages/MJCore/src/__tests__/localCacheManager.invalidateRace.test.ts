import { describe, it, expect, beforeEach, vi } from 'vitest';
import { GetGlobalObjectStore } from '@memberjunction/global';
import { CacheCategory, LocalCacheManager } from '../generic/localCacheManager';
import { CompositeKey } from '../generic/compositeKey';
import { RunViewParams } from '../views/runView';
import { MockCacheStorageProvider } from './mocks/MockCacheStorageProvider';

const ENTITY = 'Widgets';
const FP = `${ENTITY}|_|_|-1|0|_|_`;
const PARAMS = { EntityName: ENTITY } as RunViewParams;

function key(id: string): CompositeKey {
    const k = new CompositeKey();
    k.KeyValuePairs = [{ FieldName: 'ID', Value: id }];
    return k;
}

function deferred<T = void>(): { promise: Promise<T>; resolve: (value: T) => void } {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(r => { resolve = r; });
    return { promise, resolve };
}

describe('LocalCacheManager invalidation race with ApplyRowChanges', () => {
    let manager: LocalCacheManager;
    let storage: MockCacheStorageProvider;

    beforeEach(async () => {
        delete GetGlobalObjectStore()['___SINGLETON__LocalCacheManager'];
        manager = LocalCacheManager.Instance;
        storage = new MockCacheStorageProvider();
        await manager.Initialize(storage);
        await manager.SetRunViewResult(FP, PARAMS, [{ ID: '1', Name: 'V1' }], '2026-01-01T00:00:00.000Z');
    });

    it('InvalidateRunViewResult during ApplyRowChanges read does not leave an unindexed zombie slot', async () => {
        const readEntered = deferred();
        const releaseRead = deferred();
        const originalGetItem = storage.GetItem.bind(storage);

        vi.spyOn(storage, 'GetItem').mockImplementation(async (k: string, c?: string) => {
            const result = await originalGetItem(k, c);
            if (k === FP && c === CacheCategory.RunViewCache) {
                readEntered.resolve();
                await releaseRead.promise;
            }
            return result;
        });

        const applyPromise = manager.ApplyRowChanges(
            FP,
            [{ Key: key('1'), Row: { ID: '1', Name: 'V2', __mj_UpdatedAt: '2026-01-02T00:00:00.000Z' } }],
            '2026-01-02T00:00:00.000Z'
        );

        await readEntered.promise;

        const invalidatePromise = manager.InvalidateRunViewResult(FP);
        releaseRead.resolve();

        await Promise.all([applyPromise, invalidatePromise]);

        vi.restoreAllMocks();
        expect(await storage.GetItem(FP, CacheCategory.RunViewCache)).toBeNull();
        expect(await manager.GetRunViewResult(FP)).toBeNull();
        expect(manager.GetAllEntries().find(e => e.key === FP)).toBeUndefined();
    });

    it('InvalidateEntityCaches during ApplyRowChanges read does not leave an unindexed zombie slot', async () => {
        const readEntered = deferred();
        const releaseRead = deferred();
        const originalGetItem = storage.GetItem.bind(storage);

        vi.spyOn(storage, 'GetItem').mockImplementation(async (k: string, c?: string) => {
            const result = await originalGetItem(k, c);
            if (k === FP && c === CacheCategory.RunViewCache) {
                readEntered.resolve();
                await releaseRead.promise;
            }
            return result;
        });

        const applyPromise = manager.ApplyRowChanges(
            FP,
            [{ Key: key('1'), Row: { ID: '1', Name: 'V2', __mj_UpdatedAt: '2026-01-02T00:00:00.000Z' } }],
            '2026-01-02T00:00:00.000Z'
        );

        await readEntered.promise;

        const invalidatePromise = manager.InvalidateEntityCaches(ENTITY);
        releaseRead.resolve();

        await Promise.all([applyPromise, invalidatePromise]);

        vi.restoreAllMocks();
        expect(await storage.GetItem(FP, CacheCategory.RunViewCache)).toBeNull();
        expect(await manager.GetRunViewResult(FP)).toBeNull();
        expect(manager.GetAllEntries().find(e => e.key === FP)).toBeUndefined();
    });

    it('ClearByType("runview") during ApplyRowChanges read does not leave an unindexed zombie slot', async () => {
        const readEntered = deferred();
        const releaseRead = deferred();
        const originalGetItem = storage.GetItem.bind(storage);

        vi.spyOn(storage, 'GetItem').mockImplementation(async (k: string, c?: string) => {
            const result = await originalGetItem(k, c);
            if (k === FP && c === CacheCategory.RunViewCache) {
                readEntered.resolve();
                await releaseRead.promise;
            }
            return result;
        });

        const applyPromise = manager.ApplyRowChanges(
            FP,
            [{ Key: key('1'), Row: { ID: '1', Name: 'V2', __mj_UpdatedAt: '2026-01-02T00:00:00.000Z' } }],
            '2026-01-02T00:00:00.000Z'
        );

        await readEntered.promise;

        const clearPromise = manager.ClearByType('runview');
        releaseRead.resolve();

        await Promise.all([applyPromise, clearPromise]);

        vi.restoreAllMocks();
        expect(await storage.GetItem(FP, CacheCategory.RunViewCache)).toBeNull();
        expect(await manager.GetRunViewResult(FP)).toBeNull();
        expect(manager.GetAllEntries().find(e => e.key === FP)).toBeUndefined();
    });

    it('ClearAll during ApplyRowChanges read does not leave an unindexed zombie slot', async () => {
        const readEntered = deferred();
        const releaseRead = deferred();
        const originalGetItem = storage.GetItem.bind(storage);

        vi.spyOn(storage, 'GetItem').mockImplementation(async (k: string, c?: string) => {
            const result = await originalGetItem(k, c);
            if (k === FP && c === CacheCategory.RunViewCache) {
                readEntered.resolve();
                await releaseRead.promise;
            }
            return result;
        });

        const applyPromise = manager.ApplyRowChanges(
            FP,
            [{ Key: key('1'), Row: { ID: '1', Name: 'V2', __mj_UpdatedAt: '2026-01-02T00:00:00.000Z' } }],
            '2026-01-02T00:00:00.000Z'
        );

        await readEntered.promise;

        const clearPromise = manager.ClearAll();
        releaseRead.resolve();

        await Promise.all([applyPromise, clearPromise]);

        vi.restoreAllMocks();
        expect(await storage.GetItem(FP, CacheCategory.RunViewCache)).toBeNull();
        expect(await manager.GetRunViewResult(FP)).toBeNull();
        expect(manager.GetAllEntries().find(e => e.key === FP)).toBeUndefined();
    });
});
