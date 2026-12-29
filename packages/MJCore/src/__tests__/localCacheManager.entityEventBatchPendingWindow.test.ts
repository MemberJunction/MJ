import { describe, it, expect, beforeEach, vi } from 'vitest';
import { GetGlobalObjectStore, MJEventType, MJGlobal } from '@memberjunction/global';
import { CacheCategory, LocalCacheManager } from '../generic/localCacheManager';
import { BaseEntity } from '../generic/baseEntity';
import { RunViewParams } from '../views/runView';
import { MockCacheStorageProvider } from './mocks/MockCacheStorageProvider';

const ENTITY = 'Widgets';
const UNFILTERED = `${ENTITY}|_|_|-1|0|_|_`;
const FILTERED = `${ENTITY}|Color='red'|_|-1|0|_|_`;
const PARAMS = { EntityName: ENTITY } as RunViewParams;
const ENTITY_INFO = { Name: ENTITY, PrimaryKeys: [{ Name: 'ID' }], AllowCaching: true };

function deferred<T = void>(): { promise: Promise<T>; resolve: (value: T) => void } {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(r => { resolve = r; });
    return { promise, resolve };
}

function raiseSave(owner: object, fields: Record<string, unknown>): void {
    const live = { ...fields };
    MJGlobal.Instance.RaiseEvent({
        event: MJEventType.ComponentEvent,
        eventCode: BaseEntity.BaseEventCode,
        component: null,
        args: {
            type: 'save',
            payload: null,
            baseEntity: { EntityInfo: ENTITY_INFO, ProviderToUse: owner, GetAll: () => ({ ...live }) },
        },
    });
}

describe('LocalCacheManager entity-event batch pending window during async settle', () => {
    let manager: LocalCacheManager;
    let storage: MockCacheStorageProvider;

    beforeEach(async () => {
        delete GetGlobalObjectStore()['___SINGLETON__LocalCacheManager'];
        manager = LocalCacheManager.Instance;
        storage = new MockCacheStorageProvider();
        await manager.Initialize(storage);
        await manager.SetRunViewResult(UNFILTERED, PARAMS, [{ ID: '1', Name: 'V1' }], '');
    });

    it('keeps entity pending until EndEntityEventBatch finishes applying row changes', async () => {
        const writeEntered = deferred();
        const releaseWrite = deferred();
        const originalSetItem = storage.SetItem.bind(storage);
        const filteredWrites: string[] = [];

        vi.spyOn(storage, 'SetItem').mockImplementation(async (k: string, v: unknown, c?: string) => {
            if (k === FILTERED) {
                filteredWrites.push(k);
            }
            if (k === UNFILTERED && c === CacheCategory.RunViewCache) {
                writeEntered.resolve();
                await releaseWrite.promise;
            }
            return originalSetItem(k, v as never, c);
        });

        const owner = { name: 'provider' };
        manager.BeginEntityEventBatch(owner);
        raiseSave(owner, { ID: '1', Name: 'V2' });

        const endPromise = manager.EndEntityEventBatch(owner, true);
        await writeEntered.promise;

        // While applyEntityEventBatch is still awaiting storage write, reads must miss
        // instead of returning stale V1, and fills must remain gated.
        expect(await manager.GetRunViewResult(UNFILTERED)).toBeNull();
        expect((await manager.GetRunViewResults([UNFILTERED])).get(UNFILTERED)).toBeNull();
        await manager.SetRunViewResult(FILTERED, PARAMS, [{ ID: '1', Name: 'V1' }], '');
        expect(filteredWrites).toHaveLength(0);

        releaseWrite.resolve();
        await endPromise;

        const updated = await manager.GetRunViewResult(UNFILTERED);
        expect(updated?.results).toEqual([{ ID: '1', Name: 'V2' }]);
    });

    it('keeps entity pending until AbandonEntityEventBatch finishes invalidating slots', async () => {
        const removeEntered = deferred();
        const releaseRemove = deferred();
        const originalRemove = storage.Remove.bind(storage);

        vi.spyOn(storage, 'Remove').mockImplementation(async (k: string, c?: string) => {
            if (k === UNFILTERED && c === CacheCategory.RunViewCache) {
                removeEntered.resolve();
                await releaseRemove.promise;
            }
            return originalRemove(k, c);
        });

        const owner = { name: 'provider' };
        manager.BeginEntityEventBatch(owner);
        raiseSave(owner, { ID: '1', Name: 'V2' });

        const abandonPromise = manager.AbandonEntityEventBatch(owner);
        await removeEntered.promise;

        // While invalidateBatchEntities is still removing the slot, reads must miss.
        expect(await manager.GetRunViewResult(UNFILTERED)).toBeNull();

        releaseRemove.resolve();
        await abandonPromise;

        expect(await manager.GetRunViewResult(UNFILTERED)).toBeNull();
        // Pending state must be released after abandon finishes so new fills work.
        await manager.SetRunViewResult(UNFILTERED, PARAMS, [{ ID: '1', Name: 'fresh' }], '');
        expect((await manager.GetRunViewResult(UNFILTERED))?.results).toEqual([{ ID: '1', Name: 'fresh' }]);
    });

    it('releases pending state even when batch apply throws', async () => {
        vi.spyOn(storage, 'GetItem').mockRejectedValueOnce(new Error('storage failure'));

        const owner = { name: 'provider' };
        manager.BeginEntityEventBatch(owner);
        raiseSave(owner, { ID: '1', Name: 'V2' });

        await manager.EndEntityEventBatch(owner, true);

        // Pending must be released so subsequent cache fills succeed.
        await manager.SetRunViewResult(UNFILTERED, PARAMS, [{ ID: '1', Name: 'recovered' }], '');
        expect((await manager.GetRunViewResult(UNFILTERED))?.results).toEqual([{ ID: '1', Name: 'recovered' }]);
    });
});
