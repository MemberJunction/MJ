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
});
