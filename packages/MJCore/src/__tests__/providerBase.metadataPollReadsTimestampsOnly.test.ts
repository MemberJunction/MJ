/**
 * A periodic metadata check reads the full stored snapshot only when it may differ from what the
 * process holds.
 *
 * Every check used to download, decompress and deserialize the whole snapshot (3.7 MB on a real
 * database, ~230 ms) before comparing timestamps, even when nothing had changed. On a shared cache
 * that happened on every server at every poll.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { DatasetItemFilterType, DatasetStatusResultType, ILocalStorageProvider, IMetadataProvider, ProviderConfigDataBase } from '../generic/interfaces';
import { MetadataSnapshotTimes } from '../generic/metadataSnapshotTimes';
import { UserInfo } from '../generic/securityInfo';
import { TestMetadataProvider } from './mocks/TestMetadataProvider';
import { MockCacheStorageProvider } from './mocks/MockCacheStorageProvider';

const DATA_KEY = '___MJCore_Metadata_AllMetadata';
const TIMESTAMPS_KEY = '___MJCore_Metadata_Timestamps';
const DB_UPDATED_AT = new Date('2026-09-01T00:00:00.000Z');

/** Counts which keys the provider reads from its store. */
class CountingStore extends MockCacheStorageProvider {
    public Reads = new Map<string, number>();

    override async GetItems<T = unknown>(keys: string[], category?: string): Promise<Map<string, T | null>> {
        for (const key of keys) {
            this.Reads.set(key, (this.Reads.get(key) ?? 0) + 1);
        }
        return super.GetItems<T>(keys, category);
    }

    public ReadsOf(key: string): number {
        return this.Reads.get(key) ?? 0;
    }
}

class StoredMetadataProvider extends TestMetadataProvider {
    constructor(private readonly store: ILocalStorageProvider) {
        super();
    }

    public override get LocalStorageProvider(): ILocalStorageProvider {
        return this.store;
    }

    /** What the database reports; the same on every check unless a test changes it. */
    public DatabaseUpdatedAt = DB_UPDATED_AT;

    public override async GetDatasetStatusByName(datasetName: string, _filters?: DatasetItemFilterType[], _user?: UserInfo, _provider?: IMetadataProvider): Promise<DatasetStatusResultType> {
        StoredMetadataProvider.MarkNativeStatusDate(this.DatabaseUpdatedAt);
        return { DatasetID: 'mock-dataset-id', DatasetName: datasetName, Success: true, Status: 'Ready', LatestUpdateDate: this.DatabaseUpdatedAt, EntityUpdateDates: [] };
    }
}

describe('periodic metadata check', () => {
    let store: CountingStore;
    let provider: StoredMetadataProvider;

    beforeEach(async () => {
        store = new CountingStore();
        provider = new StoredMetadataProvider(store);
        provider.setMockDelay(0);
        await provider.Config(new ProviderConfigDataBase({}, '__mj', [], [], true));
        expect(provider.Entities.length).toBeGreaterThan(0);
        expect(await store.GetItem(TIMESTAMPS_KEY)).not.toBeNull(); // Config saved a snapshot
        store.Reads.clear();
    });

    it('persists both server precisions so mixed replicas settle and a later edit is still visible', async () => {
        const updated = new Date('2026-09-01T00:00:00.950Z');
        provider.DatabaseUpdatedAt = updated;
        await provider.RefreshIfNeeded(undefined, true);
        const saved = await store.GetItem<string>(TIMESTAMPS_KEY);
        const legacy: { UpdatedAt: string }[] = JSON.parse(saved!);
        expect(legacy[0].UpdatedAt).toBe(DB_UPDATED_AT.toISOString());

        const peer = new StoredMetadataProvider(store);
        peer.DatabaseUpdatedAt = updated;
        peer.setMockDelay(0);
        expect(await peer.CheckToSeeIfRefreshNeeded(undefined, true)).toBe(false);
        await peer.SaveLocalMetadataToStorage();
        expect(await store.GetItem<string>(TIMESTAMPS_KEY)).toBe(saved);
        expect(await provider.CheckToSeeIfRefreshNeeded(undefined, true)).toBe(false);
        peer.DatabaseUpdatedAt = new Date('2026-09-01T00:00:00.951Z');
        expect(await peer.CheckToSeeIfRefreshNeeded(undefined, true)).toBe(true);
    });

    it('reads only the timestamps when the stored snapshot is the one held', async () => {
        expect(await provider.CheckToSeeIfRefreshNeeded(undefined, true)).toBe(false);
        expect(await provider.CheckToSeeIfRefreshNeeded(undefined, true)).toBe(false);
        expect(store.ReadsOf(DATA_KEY)).toBe(0);
        expect(store.ReadsOf(TIMESTAMPS_KEY)).toBe(2);
    });

    it('loads the full snapshot when another process stored a different one', async () => {
        const peerTimestamps = [{ ID: '', Type: 'All Entity Metadata', UpdatedAt: '2026-09-02T00:00:00.000Z', RowCount: 0 }];
        await store.SetItem(TIMESTAMPS_KEY, JSON.stringify(peerTimestamps));

        const obsolete = await provider.CheckToSeeIfRefreshNeeded(undefined, true);

        expect(store.ReadsOf(DATA_KEY)).toBe(1);
        expect(obsolete).toBe(true); // the peer's snapshot is not what the database reports
        // Having loaded it, the next check is back to reading timestamps only.
        store.Reads.clear();
        await provider.CheckToSeeIfRefreshNeeded(undefined, true);
        expect(store.ReadsOf(DATA_KEY)).toBe(0);
    });

    it('after the store is cleared, compares the held metadata with the database instead of assuming it is stale', async () => {
        await store.Remove(TIMESTAMPS_KEY);
        await store.Remove(DATA_KEY);

        // The database has not changed, so the metadata this process holds is still current.
        expect(await provider.CheckToSeeIfRefreshNeeded(undefined, true)).toBe(false);
        expect(store.ReadsOf(DATA_KEY)).toBe(1);
        expect(provider.Entities.length).toBeGreaterThan(0);

        // Nothing is stored now, so later checks do not read the (absent) snapshot again.
        store.Reads.clear();
        expect(await provider.CheckToSeeIfRefreshNeeded(undefined, true)).toBe(false);
        expect(store.ReadsOf(DATA_KEY)).toBe(0);
    });

    it('after the store is cleared, reports stale when the database did change', async () => {
        await store.Remove(TIMESTAMPS_KEY);
        await store.Remove(DATA_KEY);
        provider.DatabaseUpdatedAt = new Date('2026-09-05T00:00:00.000Z');
        expect(await provider.CheckToSeeIfRefreshNeeded(undefined, true)).toBe(true);
    });
});

describe('metadata snapshot timestamps', () => {
    it('preserves exact native item and rollup dates while leaving unmarked dates unchanged', () => {
        const precise = new Date('2026-09-01T00:00:00.950Z');
        MetadataSnapshotTimes.MarkNative(precise);
        const stamps = [
            { ID: 'first', Type: 'MJ: Entities', UpdatedAt: precise, RowCount: 1 },
            { ID: 'second', Type: 'MJ: Fields', UpdatedAt: new Date(precise), RowCount: 2 },
            { ID: '', Type: 'All Entity Metadata', UpdatedAt: precise, RowCount: 3 },
        ];
        const raw = MetadataSnapshotTimes.Serialize(stamps);
        const old: { UpdatedAt: string }[] = JSON.parse(raw);
        expect(old.map(s => s.UpdatedAt)).toEqual([
            DB_UPDATED_AT.toISOString(), precise.toISOString(), DB_UPDATED_AT.toISOString(),
        ]);
        const restored = MetadataSnapshotTimes.Parse(raw);
        expect(JSON.stringify(restored)).toEqual(JSON.stringify(stamps));
        expect(MetadataSnapshotTimes.Serialize(restored)).toEqual(raw);
        expect(MetadataSnapshotTimes.Parse(JSON.stringify(stamps))).toEqual(JSON.parse(JSON.stringify(stamps)));
        expect(MetadataSnapshotTimes.Serialize(null)).toBe('null');
    });

    it.each([1, 2.5, 'invalid', DB_UPDATED_AT.getTime() + 1500])('discards an inconsistent precise marker (%s)', ms => {
        const stamp = { ID: '', Type: 'All Entity Metadata', UpdatedAt: DB_UPDATED_AT.toISOString(), RowCount: 1 };
        const stale = JSON.stringify([{ ...stamp, UpdatedAtEpochMs: ms }]);
        expect(MetadataSnapshotTimes.Parse(stale)).toEqual([stamp]);
    });
});
