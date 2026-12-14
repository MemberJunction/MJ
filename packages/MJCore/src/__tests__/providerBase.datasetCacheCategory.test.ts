/**
 * The dataset cache's category, and the freshness comparison that depends on it.
 *
 * All six `ProviderBase` functions that touch the dataset cache must name the same category. Every
 * storage provider isolates by category, so a reader and a writer that disagree can never meet — and
 * because the warm read falls back to refetching from the server, a disagreement makes the cache
 * silently useless rather than wrong.
 *
 * Two properties that needs:
 *
 *  1. **The warm path serves from the cache.** The server fetch count is the only witness; comparing
 *     the two returned datasets passes whether the second call was served or refetched.
 *  2. **`ClearCategory('DatasetCache')` actually clears datasets**, rather than reporting success
 *     over an empty namespace.
 *
 * The freshness cases cover `DatasetRowCountsMatch`, which `GetAndCacheDatasetByName` and
 * `IsDatasetCacheUpToDate` share. They only run when the warm path hits, so they are easy to leave
 * untested by accident.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { DatasetContextChangedError, ProviderBase } from '../generic/providerBase';
import { InMemoryLocalStorageProvider } from '../generic/InMemoryLocalStorageProvider';
import {
    DatasetItemFilterType,
    DatasetResultType,
    DatasetStatusResultType,
    EntityRecordNameInput,
    EntityRecordNameResult,
    ILocalStorageProvider,
} from '../generic/interfaces';
import { CompositeKey } from '../generic/compositeKey';

const DATASET = 'MJ_Metadata';
const ENTITY_ID = 'E1000000-0000-0000-0000-000000000001';
const CACHED_AT = new Date('2026-06-01T12:00:00.000Z');

/** A dataset carrying one entity with `rowCount` rows, stamped `latestUpdate`. */
function dataset(rowCount: number, latestUpdate: Date = CACHED_AT): DatasetResultType {
    return {
        DatasetID: 'D1',
        DatasetName: DATASET,
        Success: true,
        Status: 'OK',
        LatestUpdateDate: latestUpdate,
        Results: [
            {
                Code: 'Entities',
                EntityName: 'MJ: Entities',
                EntityID: ENTITY_ID,
                Results: Array.from({ length: rowCount }, (_, i) => ({ ID: `row-${i}` })),
            },
        ],
    };
}

/** A server status reporting `rowCount` rows for the one entity, stamped `latestUpdate`. */
function status(rowCount: number, latestUpdate: Date = CACHED_AT): DatasetStatusResultType {
    return {
        DatasetID: 'D1',
        DatasetName: DATASET,
        Success: true,
        Status: 'OK',
        LatestUpdateDate: latestUpdate,
        EntityUpdateDates: [
            { EntityName: 'MJ: Entities', EntityID: ENTITY_ID, UpdateDate: latestUpdate, RowCount: rowCount },
        ],
    };
}

/** A server status with nothing to compare — the / plan case. */
function statusWithNoCounts(latestUpdate: Date = CACHED_AT): DatasetStatusResultType {
    return { ...status(0, latestUpdate), EntityUpdateDates: [] };
}

class TestProvider extends ProviderBase {
    public readonly Storage = new InMemoryLocalStorageProvider();

    /** Server round trips. The only honest witness that the warm path served from cache. */
    public DatasetFetchCount = 0;
    public StatusFetchCount = 0;

    public DatasetToReturn: DatasetResultType = dataset(2);
    public StatusToReturn: DatasetStatusResultType | null = status(2);

    public override get LocalStorageProvider(): ILocalStorageProvider {
        return this.Storage;
    }

    public override get InstanceConnectionString(): string {
        return 'test://dataset-cache';
    }

    public override async GetDatasetByName(): Promise<DatasetResultType> {
        this.DatasetFetchCount++;
        return this.DatasetToReturn;
    }

    public override async GetDatasetStatusByName(): Promise<DatasetStatusResultType> {
        this.StatusFetchCount++;
        return this.StatusToReturn as DatasetStatusResultType;
    }

    /** Reaches the protected comparison the two freshness paths now share. */
    public RowCountsMatch(cached: DatasetResultType | null | undefined, s: DatasetStatusResultType): boolean {
        return this.DatasetRowCountsMatch(cached, s);
    }

    /** The keys the store holds in a category, for asserting where a write landed. */
    public async KeysIn(category: string): Promise<string[]> {
        return await this.Storage.GetCategoryKeys(category);
    }

    public DatasetKey(itemFilters?: DatasetItemFilterType[]): string {
        return this.GetDatasetCacheKey(DATASET, itemFilters);
    }

    // ── abstract surface these tests do not exercise ───────────────────────────
    protected get AllowRefresh() { return false; }
    public get DatabaseConnection(): never { throw new Error('Unexpected connection'); }
    protected get Metadata(): never { throw new Error('Unexpected metadata access'); }
    protected InternalRunView(): never { throw new Error('Unexpected view'); }
    protected InternalRunViews(): never { throw new Error('Unexpected views'); }
    protected InternalRunQuery(): never { throw new Error('Unexpected query'); }
    protected InternalRunQueries(): never { throw new Error('Unexpected queries'); }
    protected InternalExecuteQueryFromSpec(): never { throw new Error('Unexpected query spec'); }
    protected searchEntitiesSemanticPass(): never { throw new Error('Unexpected search'); }
    protected GetCurrentUser(): never { throw new Error('Unexpected user lookup'); }
    protected async InternalGetEntityRecordName(entityName: string, compositeKey: CompositeKey): Promise<string> {
        return `${entityName}:${compositeKey.ToString()}`;
    }
    protected async InternalGetEntityRecordNames(info: EntityRecordNameInput[]): Promise<EntityRecordNameResult[]> {
        return info.map((i) => ({
            EntityName: i.EntityName,
            CompositeKey: i.CompositeKey,
            Status: 'success',
            Success: true,
            RecordName: `${i.EntityName}:${i.CompositeKey.ToString()}`,
        }));
    }
    get ProviderType() { return 0 as never; }
    get StartedAt() { return new Date(); }
    async GetRecordFavoriteStatus() { return false; }
    async SetRecordFavoriteStatus() {}
    async GetRecordDuplicates() { return null as never; }
    async MergeRecords() { return null as never; }
    async GetRecordDependencies() { return [] as never; }
    async CreateTransactionGroup() { return null as never; }
    async Refresh() { return true; }
    get AllEntities() { return []; }
    get AllApplications() { return []; }
    get CurrentUser() { return null as never; }
    get Entities() { return []; }
    get Applications() { return []; }
    get LatestLocalMetadataTimestamps() { return []; }
    get LatestRemoteMetadataTimestamps() { return []; }
}

describe('ProviderBase dataset cache — the category every call site shares', () => {
    let provider: TestProvider;

    beforeEach(() => {
        provider = new TestProvider();
    });

    /**
     * REGRESSION PIN. Against the un-fixed code this fails with
     * `expected 2 to be 1` — the warm call read `DatasetCache`, found nothing, and refetched.
     */
    it('serves the second call from cache instead of going back to the server', async () => {
        const cold = await provider.GetAndCacheDatasetByName(DATASET);
        expect(cold.Results[0].Results.length).toBe(2);
        expect(provider.DatasetFetchCount).toBe(1);

        const warm = await provider.GetAndCacheDatasetByName(DATASET);

        expect(provider.DatasetFetchCount).toBe(1);
        expect(warm.Results[0].Results.length).toBe(2);
    });

    /**
     * REGRESSION PIN. Against the un-fixed code the writes land in `default`, so this fails with
     * `expected [] to have a length of 2` on the DatasetCache assertion.
     */
    it('writes the blob and its _date proxy into the DatasetCache category, not default', async () => {
        await provider.CacheDataset(DATASET, null, dataset(2));

        const key = provider.DatasetKey();
        const inCategory = await provider.KeysIn(ProviderBase.DatasetCacheCategory);
        expect(inCategory).toHaveLength(2);
        expect(inCategory).toContain(key);
        expect(inCategory).toContain(`${key}_date`);

        expect(await provider.KeysIn('default')).toHaveLength(0);
    });

    /**
     * REGRESSION PIN — the honesty of `mj cache clear --category DatasetCache`. Against the un-fixed
     * code the keys sit in `default`, so clearing `DatasetCache` removes nothing while reporting
     * success and this fails with `expected true to be false`.
     */
    it('ClearCategory(DatasetCache) actually removes a cached dataset', async () => {
        await provider.CacheDataset(DATASET, null, dataset(2));
        expect(await provider.IsDatasetCached(DATASET)).toBe(true);

        await provider.Storage.ClearCategory(ProviderBase.DatasetCacheCategory);

        expect(await provider.IsDatasetCached(DATASET)).toBe(false);
        expect(await provider.GetCachedDataset(DATASET)).toBeUndefined();
        expect(await provider.GetLocalDatasetTimestamp(DATASET)).toBeUndefined();
    });

    /**
     * REGRESSION PIN. The six functions must agree on the category, not merely each be
     * self-consistent: a write by `CacheDataset` has to be visible to all four readers. Against the
     * un-fixed code the four readers agreed with each other in `default` and only the warm path
     * disagreed, so this case passes there — it fails only if a future change splits the readers.
     * Kept as the explicit statement of the invariant the constant exists to hold.
     */
    it('every reader sees what CacheDataset wrote', async () => {
        await provider.CacheDataset(DATASET, null, dataset(2));

        expect(await provider.IsDatasetCached(DATASET)).toBe(true);
        expect((await provider.GetLocalDatasetTimestamp(DATASET))?.getTime()).toBe(CACHED_AT.getTime());
        expect((await provider.GetCachedDataset(DATASET))?.Results[0].Results.length).toBe(2);

        provider.StatusToReturn = status(2);
        expect(await provider.IsDatasetCacheUpToDate(DATASET)).toBe(true);
    });

    it('ClearDatasetCache removes what CacheDataset wrote', async () => {
        await provider.CacheDataset(DATASET, null, dataset(2));
        await provider.ClearDatasetCache(DATASET);

        expect(await provider.IsDatasetCached(DATASET)).toBe(false);
        expect(await provider.KeysIn(ProviderBase.DatasetCacheCategory)).toHaveLength(0);
    });

    it('keeps the original filter key through storage reads and a request in flight', async () => {
        const filters = [{ ItemCode: 'Entities', Filter: "Name='A'" }];
        const original = filters.map(filter => ({ ...filter }));
        const changed = [{ ItemCode: 'Entities', Filter: "Name='B'" }];
        class PendingProvider extends TestProvider {
            public override async GetDatasetByName(_name?: string, sent?: DatasetItemFilterType[]): Promise<DatasetResultType> {
                expect(sent).toEqual(original);
                filters[0].Filter = "Name='C'";
                expect(sent).toEqual(original);
                return dataset(2);
            }
        }
        const source = new PendingProvider();
        const pending = source.GetAndCacheDatasetByName(DATASET, filters);
        filters[0].Filter = changed[0].Filter;
        await pending;
        expect((await source.GetCachedDataset(DATASET, original))?.Results[0].Results).toHaveLength(2);
        expect(await source.GetCachedDataset(DATASET, changed)).toBeUndefined();
        expect(await source.GetCachedDataset(DATASET, filters)).toBeUndefined();
    });

    it('keys datasets by their item filters, so two filter sets do not share a slot', async () => {
        const filters: DatasetItemFilterType[] = [{ ItemCode: 'Entities', Filter: "Name='X'" }];
        await provider.CacheDataset(DATASET, null, dataset(2));
        await provider.CacheDataset(DATASET, filters, dataset(5));

        expect((await provider.GetCachedDataset(DATASET))?.Results[0].Results.length).toBe(2);
        expect((await provider.GetCachedDataset(DATASET, filters))?.Results[0].Results.length).toBe(5);
    });
});

describe('ProviderBase dataset freshness — the comparison the dead category masked', () => {
    let provider: TestProvider;

    beforeEach(() => {
        provider = new TestProvider();
    });

    /**
     * REGRESSION PIN for the unification. The pre-unification warm path dereferenced
     * `cachedDataset.Results.find(...)` unguarded, so a blob without `Results` threw
     * `TypeError: Cannot read properties of undefined (reading 'find')` out of
     * `GetAndCacheDatasetByName` — and that call sits on the metadata bootstrap path, where a throw
     * replaces a server refetch with a failure to load metadata. Unreachable while the category was
     * broken; reachable the moment it was fixed. `IsDatasetCacheUpToDate` already guarded it, which
     * is the drift the shared helper removes.
     */
    it('refetches rather than throwing when a cached blob has no Results', async () => {
        const malformed = { ...dataset(2) } as DatasetResultType;
        delete (malformed as { Results?: unknown }).Results;

        const key = provider.DatasetKey();
        await provider.Storage.SetItem(key, malformed, ProviderBase.DatasetCacheCategory);
        await provider.Storage.SetItem(`${key}_date`, CACHED_AT.toISOString(), ProviderBase.DatasetCacheCategory);
        provider.StatusToReturn = status(2);

        const result = await provider.GetAndCacheDatasetByName(DATASET);

        expect(provider.DatasetFetchCount).toBe(1);
        expect(result.Results[0].Results.length).toBe(2);
    });

    /**
     * INVARIANT PIN. A status with no per-entity counts never touches the blob and is
     * judged on its timestamp alone, so it is up to date. An early `return false` for an unreadable
     * blob looked strictly safer and was a regression: it made such a dataset permanently stale,
     * reloading on every check. `dataset-cache.DS2` caught that; no unit test described the case,
     * which is why this one exists. It cannot be made to fail against the un-fixed code.
     */
    it('judges a dataset with no per-entity counts on its timestamp alone', async () => {
        expect(provider.RowCountsMatch(dataset(2), statusWithNoCounts())).toBe(true);
        expect(provider.RowCountsMatch(null, statusWithNoCounts())).toBe(true);
        expect(provider.RowCountsMatch(undefined, statusWithNoCounts())).toBe(true);

        await provider.CacheDataset(DATASET, null, dataset(2));
        provider.StatusToReturn = statusWithNoCounts();
        expect(await provider.IsDatasetCacheUpToDate(DATASET)).toBe(true);
    });

    /**
     * INVARIANT PIN. The blob and its `_date` proxy expire independently and a clear removes them in
     * order, so a date can outlive its blob. With a count to compare and no blob the comparison
     * cannot be made, which is "not up to date" — refetch.
     */
    it('reports not-up-to-date when a count must be compared but the blob is gone', async () => {
        expect(provider.RowCountsMatch(null, status(2))).toBe(false);
        expect(provider.RowCountsMatch(undefined, status(2))).toBe(false);

        // The date outliving the blob is the live shape of this, not a contrivance.
        const key = provider.DatasetKey();
        await provider.Storage.SetItem(`${key}_date`, CACHED_AT.toISOString(), ProviderBase.DatasetCacheCategory);
        provider.StatusToReturn = status(2);

        expect(await provider.IsDatasetCached(DATASET)).toBe(true);
        expect(await provider.IsDatasetCacheUpToDate(DATASET)).toBe(false);
    });

    /**
     * The whole point of the row-count check: a pure DELETE leaves `LatestUpdateDate` untouched, so
     * the timestamp comparison passes and only the count betrays it. This is the staleness the warm
     * path must not serve, and it could not have been observed while the path never hit.
     */
    it('does not serve a cached dataset after rows were deleted behind it', async () => {
        await provider.GetAndCacheDatasetByName(DATASET);
        expect(provider.DatasetFetchCount).toBe(1);

        // Two rows deleted on the server; the dataset's timestamp is unchanged.
        provider.StatusToReturn = status(0, CACHED_AT);
        provider.DatasetToReturn = dataset(0, CACHED_AT);

        const after = await provider.GetAndCacheDatasetByName(DATASET);

        expect(provider.DatasetFetchCount).toBe(2);
        expect(after.Results[0].Results.length).toBe(0);
    });

    it.each(['stale', 'missing', 'failed', 'undated', 'duplicate', 'cancelled', 'unsupported', 'current'])('checks a %s item delta before adopting the status timestamp', async scenario => {
        const edited = new Date(CACHED_AT.getTime() + 857);
        class DeltaProvider extends TestProvider {
            public Deltas = 0;
            protected override supportsNativeDatasetItemDelta(): boolean { return true; }
            public override async GetDatasetItemsByCode(): Promise<DatasetResultType> {
                this.Deltas++;
                if (scenario === 'cancelled') throw new DatasetContextChangedError();
                if (scenario === 'unsupported') throw new Error('Missing delta support');
                const stamp = scenario === 'current' ? edited : CACHED_AT;
                const delta = dataset(2, stamp);
                delta.Results[0].LatestUpdateDate = stamp;
                if (scenario === 'missing') delta.Results = [];
                if (scenario === 'undated') delete delta.Results[0].LatestUpdateDate;
                if (scenario === 'duplicate') delta.Results.push({ ...delta.Results[0], LatestUpdateDate: edited });
                if (scenario === 'failed') {
                    delta.Results[0].LatestUpdateDate = edited;
                    delta.Results[0].Success = false;
                }
                return delta;
            }
        }
        const source = new DeltaProvider();
        const other = { EntityID: 'roles', EntityName: 'MJ: Roles', Code: 'Roles', Results: [], LatestUpdateDate: CACHED_AT };
        const initial = dataset(2);
        initial.Results[0].LatestUpdateDate = CACHED_AT;
        initial.Results.push(other);
        await source.CacheDataset(DATASET, null, initial);
        const info = status(2, edited);
        info.EntityUpdateDates.push({ EntityID: other.EntityID, EntityName: other.EntityName, UpdateDate: CACHED_AT, RowCount: 0 });
        source.StatusToReturn = info;
        source.DatasetToReturn = dataset(2, edited);
        source.DatasetToReturn.Results[0].LatestUpdateDate = edited;
        source.DatasetToReturn.Results.push(other);

        if (scenario === 'cancelled') {
            await expect(source.GetAndCacheDatasetByName(DATASET)).rejects.toBeInstanceOf(DatasetContextChangedError);
            expect(source.Deltas).toBe(1);
            expect(source.DatasetFetchCount).toBe(0);
            return;
        }
        const result = await source.GetAndCacheDatasetByName(DATASET);
        expect(source.Deltas).toBe(1);
        expect(source.DatasetFetchCount).toBe(scenario === 'current' ? 0 : 1);
        expect(result.Results[0].LatestUpdateDate).toEqual(edited);
        expect(result.LatestUpdateDate).toEqual(edited);
    });

    it('does not certify an old entity ID after merging the delta of another item', async () => {
        const edited = new Date(CACHED_AT.getTime() + 1);
        const second = { EntityID: 'roles', EntityName: 'MJ: Roles', Code: 'Roles', Results: [], LatestUpdateDate: edited };
        class ReplacedProvider extends TestProvider {
            protected override supportsNativeDatasetItemDelta(): boolean { return true; }
            public override async GetDatasetItemsByCode(): Promise<DatasetResultType> {
                return { ...dataset(2, edited), Results: [second] };
            }
        }
        const source = new ReplacedProvider();
        const held = dataset(2);
        held.Results[0].EntityID = 'replaced';
        held.Results[0].LatestUpdateDate = CACHED_AT;
        held.Results.push({ ...second, LatestUpdateDate: CACHED_AT });
        await source.CacheDataset(DATASET, null, held);
        const live = status(2);
        live.LatestUpdateDate = edited;
        live.EntityUpdateDates.push({ EntityID: second.EntityID, EntityName: second.EntityName, UpdateDate: edited, RowCount: 0 });
        source.StatusToReturn = live;
        source.DatasetToReturn = dataset(2, edited);
        source.DatasetToReturn.Results.push(second);
        const result = await source.GetAndCacheDatasetByName(DATASET);
        expect(result.Results[0].EntityID).toBe(ENTITY_ID);
        expect(source.DatasetFetchCount).toBe(1);
    });

    it('rejects a removed item even if the remaining item matches', async () => {
        const held = dataset(2);
        held.Results.push({ ...held.Results[0], EntityID: 'removed', Code: 'Removed' });
        expect(provider.RowCountsMatch(held, status(2))).toBe(false);
        await provider.CacheDataset(DATASET, null, held);
        const result = await provider.GetAndCacheDatasetByName(DATASET);
        expect(result.Results).toHaveLength(1);
        expect(provider.DatasetFetchCount).toBe(1);
    });

    it('requires all status items in a successful full fallback', async () => {
        await provider.CacheDataset(DATASET, null, dataset(2));
        const info = status(2);
        info.EntityUpdateDates.push({ ...info.EntityUpdateDates[0], EntityID: 'other', EntityName: 'Other' });
        provider.StatusToReturn = info;
        const result = await provider.GetAndCacheDatasetByName(DATASET);
        expect(result.Success).toBe(false);
        expect(await provider.IsDatasetCached(DATASET)).toBe(false);
    });

    it('does not pair two codes for one entity by their order in status', async () => {
        const newer = new Date(CACHED_AT.getTime() + 857);
        const response = dataset(2, newer);
        response.Results[0].LatestUpdateDate = CACHED_AT;
        response.Results.push({ ...response.Results[0], Code: 'Other', LatestUpdateDate: newer });
        const live = status(2, newer);
        live.EntityUpdateDates.push({ ...live.EntityUpdateDates[0], EntityID: ENTITY_ID.toLowerCase(), UpdateDate: CACHED_AT });
        await provider.CacheDataset(DATASET, null, response);
        provider.StatusToReturn = live;
        provider.DatasetToReturn = response;
        expect(await provider.IsDatasetCacheUpToDate(DATASET)).toBe(false);
        const result = await provider.GetAndCacheDatasetByName(DATASET);
        expect(result.Success).toBe(true);
        expect(result.Results).toEqual(response.Results);
        expect(provider.DatasetFetchCount).toBe(1);
    });

    it('rejects a full response still older than status on a second attempt', async () => {
        const held = dataset(2);
        held.Results[0].LatestUpdateDate = CACHED_AT;
        await provider.CacheDataset(DATASET, null, held);
        provider.StatusToReturn = status(2, new Date(CACHED_AT.getTime() + 857));
        provider.DatasetToReturn = held;
        const result = await provider.GetAndCacheDatasetByName(DATASET);
        expect(result.Success).toBe(false);
        expect(result.Results).toHaveLength(0);
        expect(provider.DatasetFetchCount).toBe(2);
        expect(await provider.IsDatasetCached(DATASET)).toBe(false);
    });

    it('does not serve a cached dataset once the server reports a newer timestamp', async () => {
        await provider.GetAndCacheDatasetByName(DATASET);
        expect(provider.DatasetFetchCount).toBe(1);

        const later = new Date(CACHED_AT.getTime() + 60_000);
        provider.StatusToReturn = status(2, later);
        provider.DatasetToReturn = dataset(3, later);

        const after = await provider.GetAndCacheDatasetByName(DATASET);

        expect(provider.DatasetFetchCount).toBe(2);
        expect(after.Results[0].Results.length).toBe(3);
    });

    it('refetches when the server reports an entity the cache does not hold', async () => {
        await provider.CacheDataset(DATASET, null, dataset(2));
        provider.StatusToReturn = {
            ...status(2),
            EntityUpdateDates: [
                { EntityName: 'MJ: Users', EntityID: 'E1000000-0000-0000-0000-0000000000FF', UpdateDate: CACHED_AT, RowCount: 2 },
            ],
        };

        expect(await provider.IsDatasetCacheUpToDate(DATASET)).toBe(false);
    });

    /**
     * A status the server could not produce is not evidence of freshness. Covered here because the
     * warm path consults the status on every call now that it actually reads the cache.
     */
    it('refetches when the server cannot report a status at all', async () => {
        await provider.GetAndCacheDatasetByName(DATASET);
        expect(provider.DatasetFetchCount).toBe(1);

        provider.StatusToReturn = null;
        await provider.GetAndCacheDatasetByName(DATASET);

        expect(provider.DatasetFetchCount).toBe(2);
        expect(await provider.IsDatasetCacheUpToDate(DATASET)).toBe(false);
    });

    it('checks the per-item time even if another table still owns the dataset maximum', async () => {
        const maximum = new Date(CACHED_AT.getTime() + 950);
        const cached = dataset(2, maximum);
        cached.Results[0].LatestUpdateDate = CACHED_AT;
        await provider.CacheDataset(DATASET, null, cached);
        const snapshot = status(2, maximum);
        snapshot.EntityUpdateDates[0].UpdateDate = new Date(CACHED_AT.getTime() + 1);
        provider.StatusToReturn = snapshot;
        expect(await provider.IsDatasetCacheUpToDate(DATASET)).toBe(false);
        await provider.GetAndCacheDatasetByName(DATASET);
        expect(provider.DatasetFetchCount).toBe(1);
    });

    it('matches when every reported count agrees with the cache', async () => {
        expect(provider.RowCountsMatch(dataset(2), status(2))).toBe(true);
        expect(provider.RowCountsMatch(dataset(3), status(2))).toBe(false);
    });

    it('does not cache a failed dataset result or throw on null LatestUpdateDate (MJ#5926, MJ#6106)', async () => {
        provider.DatasetToReturn = {
            DatasetID: '',
            DatasetName: DATASET,
            Success: false,
            Status: 'User restricted@example.com does not have read permissions on MJ: Templates',
            LatestUpdateDate: null as unknown as Date,
            Results: null as unknown as DatasetResultType['Results'],
        };

        const result = await provider.GetAndCacheDatasetByName(DATASET);

        expect(result.Success).toBe(false);
        expect(result.Status).toContain('does not have read permissions');
        expect(await provider.KeysIn(ProviderBase.DatasetCacheCategory)).toHaveLength(0);
    });

    it('CacheDataset refuses a failed or undated dataset without writing a dangling data key (MJ#5926)', async () => {
        const failedDataset: DatasetResultType = {
            DatasetID: '',
            DatasetName: DATASET,
            Success: false,
            Status: 'Permission denied',
            LatestUpdateDate: null as unknown as Date,
            Results: [],
        };

        await expect(provider.CacheDataset(DATASET, undefined, failedDataset)).resolves.toBeUndefined();
        expect(await provider.KeysIn(ProviderBase.DatasetCacheCategory)).toHaveLength(0);

        const undatedDataset: DatasetResultType = {
            DatasetID: 'D1',
            DatasetName: DATASET,
            Success: true,
            Status: 'OK',
            LatestUpdateDate: null as unknown as Date,
            Results: [],
        };

        await expect(provider.CacheDataset(DATASET, undefined, undatedDataset)).resolves.toBeUndefined();
        expect(await provider.KeysIn(ProviderBase.DatasetCacheCategory)).toHaveLength(0);
    });

    it('handles a failed status response (LatestUpdateDate: null) on a warm cache without throwing (MJ#5926, MJ#6106)', async () => {
        await provider.CacheDataset(DATASET, null, dataset(2));
        provider.StatusToReturn = {
            DatasetID: '',
            DatasetName: DATASET,
            Success: false,
            Status: 'User restricted@example.com does not have read permissions on MJ: Templates',
            LatestUpdateDate: null as unknown as Date,
            EntityUpdateDates: null as unknown as DatasetStatusResultType['EntityUpdateDates'],
        };
        provider.DatasetToReturn = {
            DatasetID: '',
            DatasetName: DATASET,
            Success: false,
            Status: 'User restricted@example.com does not have read permissions on MJ: Templates',
            LatestUpdateDate: null as unknown as Date,
            Results: [],
        };

        await expect(provider.IsDatasetCacheUpToDate(DATASET)).resolves.toBe(false);
        const result = await provider.GetAndCacheDatasetByName(DATASET);
        expect(result.Success).toBe(false);
    });
});
