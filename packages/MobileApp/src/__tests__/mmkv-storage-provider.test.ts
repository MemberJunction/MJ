import { describe, it, expect, vi } from 'vitest';

vi.mock('react-native-mmkv', () => ({
    MMKV: class {
        getString(): string | undefined { return undefined; }
        set(): void {}
        delete(): void {}
        getAllKeys(): string[] { return []; }
    },
}));

import { MMKVStorageProvider } from '../providers/mmkv-storage-provider';

describe('MMKVStorageProvider', () => {
    it('declares a store that outlives the app process, so the metadata snapshot is saved to it', () => {
        expect(new MMKVStorageProvider().SupportsCrossProcessPersistence).toBe(true);
    });

    it('falls back to in-memory overflow without throwing when backing storage hits quota limits', async () => {
        const quotaFailingMmkv = {
            getString: () => undefined,
            set: () => {
                throw new Error('QuotaExceededError: storage full');
            },
            delete: () => {},
            getAllKeys: () => [],
        };
        const storage = new MMKVStorageProvider(quotaFailingMmkv as never);
        await expect(storage.SetItem('metadata', { ok: true }, 'DatasetCache')).resolves.toBeUndefined();
        await expect(storage.GetItem<{ ok: boolean }>('metadata', 'DatasetCache')).resolves.toEqual({ ok: true });
        await expect(storage.GetCategoryKeys('DatasetCache')).resolves.toEqual(['metadata']);
        await storage.ClearCategory('DatasetCache');
        await expect(storage.GetItem('metadata', 'DatasetCache')).resolves.toBeNull();
    });

    it('deletes stale persisted snapshot on write failure so a restart sees a cache miss instead of old snapshot with new timestamps (Cycle 3 F-3)', async () => {
        const backing = new Map<string, string>();
        let failLargeWrites = false;
        const sizeLimitedMmkv = {
            getString: (key: string) => backing.get(key),
            set: (key: string, value: string) => {
                if (failLargeWrites && value.length > 100) {
                    throw new Error('QuotaExceededError: snapshot too large');
                }
                backing.set(key, value);
            },
            delete: (key: string) => {
                backing.delete(key);
            },
            getAllKeys: () => Array.from(backing.keys()),
        };

        // 1. First boot persists an initial snapshot + timestamps cleanly.
        const boot1 = new MMKVStorageProvider(sizeLimitedMmkv as never);
        await boot1.SetItem('metadata', { version: 1, entities: ['Old'] }, 'DatasetCache');
        await boot1.SetItem('timestamps', { updatedAt: '2026-01-01T00:00:00.000Z' }, 'DatasetCache');

        // 2. Storage becomes nearly full: large snapshot write throws, small timestamps write succeeds.
        failLargeWrites = true;
        const largeV2Snapshot = { version: 2, payload: 'x'.repeat(250) };
        await expect(
            boot1.SetItem('metadata', largeV2Snapshot, 'DatasetCache'),
        ).resolves.toBeUndefined();
        await expect(
            boot1.SetItem('timestamps', { updatedAt: '2026-02-01T00:00:00.000Z' }, 'DatasetCache'),
        ).resolves.toBeUndefined();

        // Current process still reads v2 from its in-memory overflow.
        await expect(boot1.GetItem('metadata', 'DatasetCache')).resolves.toEqual(largeV2Snapshot);

        // 3. Simulated app restart: new provider over the same backing store MUST see null for
        //    the snapshot rather than pairing stale v1 with the new 2026-02-01 timestamps.
        const boot2 = new MMKVStorageProvider(sizeLimitedMmkv as never);
        await expect(boot2.GetItem('metadata', 'DatasetCache')).resolves.toBeNull();
        await expect(boot2.GetItem('timestamps', 'DatasetCache')).resolves.toEqual({
            updatedAt: '2026-02-01T00:00:00.000Z',
        });
    });

    it('wipes all stored items, category indexes, and in-memory overflow when ClearAll() is called', async () => {
        const backing = new Map<string, string>();
        let failWrites = false;
        const mmkv = {
            getString: (k: string) => backing.get(k),
            set: (k: string, v: string) => {
                if (failWrites) throw new Error('QuotaExceededError');
                backing.set(k, v);
            },
            delete: (k: string) => {
                backing.delete(k);
            },
            getAllKeys: () => Array.from(backing.keys()),
            clearAll: () => {
                backing.clear();
            },
        };
        const provider = new MMKVStorageProvider(mmkv as never);
        await provider.SetItem('k1', { a: 1 }, 'datasets');
        failWrites = true;
        await provider.SetItem('k2', { b: 2 }, 'datasets');
        expect(await provider.GetItem('k1', 'datasets')).toEqual({ a: 1 });
        expect(await provider.GetItem('k2', 'datasets')).toEqual({ b: 2 });

        provider.ClearAll();
        expect(await provider.GetItem('k1', 'datasets')).toBeNull();
        expect(await provider.GetItem('k2', 'datasets')).toBeNull();
        expect(await provider.GetCategoryKeys('datasets')).toEqual([]);
    });
});
