import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import {
    CacheCategory,
    CompositeKey,
    InMemoryLocalStorageProvider,
    LocalCacheManager,
    type CacheChangedEvent,
    type LocalStorageWriteOptions,
} from '@memberjunction/core';
import { GenericDatabaseProvider } from '@memberjunction/generic-database-provider';
import { RouteSharedCacheEvent } from '../sharedCache.js';
import { PubSubManager } from '../generic/PubSubManager.js';
import { CACHE_INVALIDATION_TOPIC } from '../generic/CacheInvalidationResolver.js';

/**
 * MJ-130: pin `next`'s RunView fill-relay behaviour.
 *
 * With a shared (Redis) cache, every MJAPI process relays the other processes' RunView cache events to its own
 * connected browsers as "this entity changed" (`relayRunViewChangeToBrowsers` in `sharedCache.ts`). On `next`,
 * every plain `set` is dropped — including `MJ_Metadata` dataset slots, because `GenericDatabaseProvider`
 * writes them without `ProviderInternalScaffolding` and `LocalCacheManager` announces in-place changes on them
 * as `row_delta`. Only `row_delta` and `removed` are relayed to browsers, and every event still reaches this
 * process's own engines and caches via `LocalCacheManager.DispatchCacheChange`.
 */

/** Exposes the two protected members of `GenericDatabaseProvider` that shape a dataset slot's key. */
abstract class ProviderDatasetKeyAccess extends GenericDatabaseProvider {
    /** `ProviderBase._mjMetadataDatasetName`: the dataset whose slots hold metadata items. */
    public static get MetadataDatasetName(): string {
        return ProviderDatasetKeyAccess._mjMetadataDatasetName;
    }

    public static DatasetSegment(datasetName: string, itemCode: string): string {
        return ProviderDatasetKeyAccess.prototype.datasetCacheSegment(datasetName, itemCode);
    }
}

const cache = LocalCacheManager.Instance;
const CONNECTION = 'sql.example.test/AGU';
const PEER_PROCESS = '0f8b2c1e-5d1a-4c57-9a55-3f1f6f0b7c11';
const MEMBER_ROW_FILTER = "[UserID] = 'A1B2C3D4-0000-4000-8000-000000000001'";

/** A dataset item's slot key, built the way `GenericDatabaseProvider` builds it. */
function datasetSlotKey(datasetName: string, itemCode: string, entityName: string): string {
    return cache.GenerateRunViewFingerprint(
        { EntityName: entityName },
        CONNECTION,
        undefined,
        ProviderDatasetKeyAccess.DatasetSegment(datasetName, itemCode),
    );
}

const KEYS = {
    /** One member's rows: the member's row filter is hashed into an `rls:` segment (the seven Member Hub start slots). */
    PerMember: cache.GenerateRunViewFingerprint({ EntityName: 'MJ: User Notification Preferences' }, CONNECTION, MEMBER_ROW_FILTER),
    /** One member's rows, selected by an ordinary filter. */
    FilteredByUser: cache.GenerateRunViewFingerprint({ EntityName: 'MJ: User Settings', ExtraFilter: "UserID='A1B2C3D4-0000-4000-8000-000000000001'" }, CONNECTION),
    /** A whole table, as an engine loads it. */
    WholeTable: cache.GenerateRunViewFingerprint({ EntityName: 'MJ: AI Prompts' }, CONNECTION),
    /** An item of a dataset other than MJ_Metadata. */
    OtherDataset: datasetSlotKey('AGU_Reference', 'Sections', 'Sections'),
    /** An MJ_Metadata item: the provider's own slot. */
    MetadataDataset: datasetSlotKey(ProviderDatasetKeyAccess.MetadataDatasetName, 'EntityPermissions', 'MJ: Entity Permissions'),
} as const;

/** An event as another process's Redis provider publishes it. */
function peerEvent(
    action: CacheChangedEvent['Action'],
    cacheKey: string,
    category: string = CacheCategory.RunViewCache,
): CacheChangedEvent {
    const filled = action === 'set' ? { Data: JSON.stringify({ results: [], maxUpdatedAt: '', cachedAt: 0, lastVerifiedAt: 0 }) } : {};
    return {
        CacheKey: cacheKey,
        Category: category,
        Action: action,
        Timestamp: Date.now(),
        SourceServerId: PEER_PROCESS,
        ...filled,
    };
}

describe('MJ-130: a slot filled on another process is not announced to browsers', () => {
    let publish: MockInstance<PubSubManager['Publish']>;
    let dispatch: MockInstance<LocalCacheManager['DispatchCacheChange']>;

    beforeEach(() => {
        publish = vi.spyOn(PubSubManager.Instance, 'Publish').mockImplementation(() => undefined);
        dispatch = vi.spyOn(cache, 'DispatchCacheChange');
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('builds the keys the specs mean to test', () => {
        expect(KEYS.PerMember).toMatch(/^MJ: User Notification Preferences\|.*\|rls:[^|]+\|/);
        expect(KEYS.FilteredByUser).not.toContain('|rls:');
        expect(KEYS.OtherDataset).toContain('|ds:AGU_Reference/Sections|');
        expect(KEYS.MetadataDataset).toContain('|ds:MJ_Metadata/EntityPermissions|');
    });

    it.each([
        ['one member (a per-user row filter)', KEYS.PerMember],
        ['one member (an ordinary filter)', KEYS.FilteredByUser],
        ['a whole table', KEYS.WholeTable],
        ['an item of another dataset', KEYS.OtherDataset],
        ['a metadata dataset item', KEYS.MetadataDataset],
    ])('a set from another instance is not relayed (%s)', (_holding, key) => {
        RouteSharedCacheEvent(peerEvent('set', key), undefined);

        expect(publish).not.toHaveBeenCalled();
    });

    it('relays nothing when 1,200 members each fill their seven slots', () => {
        for (let member = 0; member < 1200; member++) {
            const rowFilter = `[UserID] = 'member-${member}'`;
            for (let slot = 0; slot < 7; slot++) {
                RouteSharedCacheEvent(
                    peerEvent('set', cache.GenerateRunViewFingerprint({ EntityName: `Dashboard List ${slot}` }, CONNECTION, rowFilter)),
                    undefined,
                );
            }
        }

        expect(dispatch).toHaveBeenCalledTimes(8400);
        expect(publish).not.toHaveBeenCalled();
    });

    it('row_delta and removed are relayed, and every event reaches DispatchCacheChange', () => {
        const fill = peerEvent('set', KEYS.WholeTable);
        RouteSharedCacheEvent(fill, undefined);
        expect(dispatch).toHaveBeenCalledTimes(1);
        expect(dispatch).toHaveBeenCalledWith(fill);
        expect(publish).not.toHaveBeenCalled();

        const delta = peerEvent('row_delta', KEYS.MetadataDataset);
        RouteSharedCacheEvent(delta, undefined);
        expect(dispatch).toHaveBeenCalledTimes(2);
        expect(dispatch).toHaveBeenLastCalledWith(delta);
        expect(publish).toHaveBeenCalledTimes(1);
        expect(publish).toHaveBeenLastCalledWith(
            CACHE_INVALIDATION_TOPIC,
            expect.objectContaining({
                entityName: 'MJ: Entity Permissions',
                primaryKeyValues: null,
                action: 'set',
                sourceServerId: PEER_PROCESS,
            }),
        );

        const removal = peerEvent('removed', KEYS.PerMember);
        RouteSharedCacheEvent(removal, undefined);
        expect(dispatch).toHaveBeenCalledTimes(3);
        expect(dispatch).toHaveBeenLastCalledWith(removal);
        expect(publish).toHaveBeenCalledTimes(2);
        expect(publish).toHaveBeenLastCalledWith(
            CACHE_INVALIDATION_TOPIC,
            expect.objectContaining({
                entityName: 'MJ: User Notification Preferences',
                primaryKeyValues: null,
                action: 'removed',
                sourceServerId: PEER_PROCESS,
            }),
        );
    });

    it.each([
        ['one member', KEYS.PerMember, 'MJ: User Notification Preferences'],
        ['a whole table', KEYS.WholeTable, 'MJ: AI Prompts'],
        ['a metadata dataset item', KEYS.MetadataDataset, 'MJ: Entity Permissions'],
    ])('relays a row saved or deleted in place in a slot holding %s', (_holding, key, entityName) => {
        RouteSharedCacheEvent(peerEvent('row_delta', key), undefined);

        expect(publish).toHaveBeenCalledTimes(1);
        expect(publish).toHaveBeenCalledWith(
            CACHE_INVALIDATION_TOPIC,
            expect.objectContaining({
                entityName,
                primaryKeyValues: null,
                action: 'set',
                sourceServerId: PEER_PROCESS,
            }),
        );
    });

    it.each([
        ['one member', KEYS.PerMember, 'MJ: User Notification Preferences'],
        ['a whole table', KEYS.WholeTable, 'MJ: AI Prompts'],
        ['a metadata dataset item', KEYS.MetadataDataset, 'MJ: Entity Permissions'],
    ])('relays the invalidation of a slot holding %s', (_holding, key, entityName) => {
        RouteSharedCacheEvent(peerEvent('removed', key), undefined);

        expect(publish).toHaveBeenCalledTimes(1);
        expect(publish).toHaveBeenCalledWith(
            CACHE_INVALIDATION_TOPIC,
            expect.objectContaining({
                entityName,
                primaryKeyValues: null,
                action: 'removed',
                sourceServerId: PEER_PROCESS,
            }),
        );
    });

    it('relays nothing for a cleared category or for a category other than RunView results', () => {
        RouteSharedCacheEvent(peerEvent('category_cleared', CacheCategory.RunViewCache), undefined);
        RouteSharedCacheEvent(peerEvent('removed', KEYS.WholeTable, CacheCategory.RunQueryCache), undefined);
        RouteSharedCacheEvent(peerEvent('set', KEYS.MetadataDataset, CacheCategory.DatasetCache), undefined);

        expect(publish).not.toHaveBeenCalled();
    });
});

/** What the cache manager asked the shared store to announce with one write (`SetItem`'s fourth argument). */
interface RecordedWrite {
    Key: string;
    Category: string | undefined;
    Options: LocalStorageWriteOptions | undefined;
}

/** An in-memory store that records each write's options and each removal, as the Redis provider receives them. */
class RecordingStore extends InMemoryLocalStorageProvider {
    public readonly Writes: RecordedWrite[] = [];
    public readonly Removals: string[] = [];

    public override async SetItem<T>(key: string, value: T, category?: string, options?: LocalStorageWriteOptions): Promise<void> {
        this.Writes.push({ Key: key, Category: category, Options: options });
        await super.SetItem(key, value, category);
    }

    public override async Remove(key: string, category?: string): Promise<void> {
        if (category === CacheCategory.RunViewCache) {
            this.Removals.push(key);
        }
        await super.Remove(key, category);
    }
}

/**
 * `next` drops every `set`, including `MJ_Metadata` dataset slots. That loses no data change because
 * `LocalCacheManager` announces a changed row in both ordinary slots and `MJ_Metadata` dataset slots as
 * `row_delta` (or as a removal), while keeping the plain `set` for fills.
 */
describe('MJ-130: what the cache manager announces with each kind of write', () => {
    const store = new RecordingStore();
    const rows = (): Array<Record<string, string>> => [
        { ID: 'row-1', Name: 'one', __mj_UpdatedAt: '2026-12-01T00:00:00.000Z' },
        { ID: 'row-2', Name: 'two', __mj_UpdatedAt: '2026-12-02T00:00:00.000Z' },
    ];
    const runViewWrites = (key: string): RecordedWrite[] => store.Writes.filter((w) => w.Key === key && w.Category === CacheCategory.RunViewCache);

    beforeAll(async () => {
        await cache.Initialize(store);
    });

    beforeEach(() => {
        store.Writes.length = 0;
        store.Removals.length = 0;
    });

    it('announces a fill as a plain set', async () => {
        const key = cache.GenerateRunViewFingerprint({ EntityName: 'Premise Fill' }, CONNECTION, MEMBER_ROW_FILTER);

        await cache.SetRunViewResult(key, { EntityName: 'Premise Fill' }, rows(), '2026-12-02T00:00:00.000Z');

        expect(runViewWrites(key)).toHaveLength(1);
        expect(runViewWrites(key)[0].Options?.pubSubAction).toBeUndefined();
    });

    it('announces a row removed in place from an ordinary slot as a row_delta', async () => {
        const key = cache.GenerateRunViewFingerprint({ EntityName: 'Premise Ordinary' }, CONNECTION);
        await cache.SetRunViewResult(key, { EntityName: 'Premise Ordinary' }, rows(), '2026-12-02T00:00:00.000Z');
        store.Writes.length = 0;

        const maintained = await cache.RemoveSingleEntity(key, CompositeKey.FromKeyValuePair('ID', 'row-1'), '2026-12-03T00:00:00.000Z');

        expect(maintained).toBe(true);
        expect(runViewWrites(key)).toHaveLength(1);
        expect(runViewWrites(key)[0].Options?.pubSubAction).toBe('row_delta');
        expect(typeof runViewWrites(key)[0].Options?.pubSubData).toBe('string');
    });

    it('an MJ_Metadata dataset slot change is announced as row_delta', async () => {
        const key = datasetSlotKey(ProviderDatasetKeyAccess.MetadataDatasetName, 'EntityPermissions', 'MJ: Entity Permissions');
        // GenericDatabaseProvider writes MJ_Metadata slots without ProviderInternalScaffolding on `next`.
        await cache.SetRunViewResult(key, { EntityName: 'MJ: Entity Permissions' }, rows(), '2026-12-02T00:00:00.000Z');
        store.Writes.length = 0;

        const maintained = await cache.RemoveSingleEntity(key, CompositeKey.FromKeyValuePair('ID', 'row-1'), '2026-12-03T00:00:00.000Z');

        expect(maintained).toBe(true);
        expect(runViewWrites(key)).toHaveLength(1);
        expect(runViewWrites(key)[0].Options?.pubSubAction).toBe('row_delta');
        expect(typeof runViewWrites(key)[0].Options?.pubSubData).toBe('string');
    });

    it('announces an invalidated slot as a removal', async () => {
        const key = cache.GenerateRunViewFingerprint({ EntityName: 'Premise Invalidated', ExtraFilter: "Status='Open'" }, CONNECTION);
        await cache.SetRunViewResult(key, { EntityName: 'Premise Invalidated', ExtraFilter: "Status='Open'" }, rows(), '2026-12-02T00:00:00.000Z');

        await cache.InvalidateRunViewResult(key);

        expect(store.Removals).toEqual([key]);
    });
});
