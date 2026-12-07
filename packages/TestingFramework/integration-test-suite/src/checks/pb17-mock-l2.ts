/**
 * PB17's in-memory stand-in for the Redis L2 under {@link TwoTierCacheStorageProvider}.
 *
 * It is typed against the members of {@link RedisLocalStorageProvider} that the two-tier provider calls,
 * so a signature that drifts from the real provider fails to compile here instead of failing at run time
 * inside the benchmark (where `LocalCacheManager` would catch the error, invalidate the slot, and PB17
 * would time the fallback rather than the in-place row delta it reports).
 */
import type { RedisLocalStorageProvider } from '@memberjunction/redis-provider';

/** The L2 members `TwoTierCacheStorageProvider` and `LocalCacheManager` reach during PB17. */
export type PB17MockL2 = Pick<
    RedisLocalStorageProvider,
    | 'SharesReferences'
    | 'SupportsCrossProcessPersistence'
    | 'SharedAcrossProcesses'
    | 'OnCacheChanged'
    | 'OnReconciliationRequired'
    | 'GetItem'
    | 'GetItems'
    | 'SetItem'
    | 'Remove'
    | 'ClearCategory'
    | 'ClearCategoryChecked'
    | 'GetCategoryKeys'
    | 'GetIndexGroupKeys'
    | 'WithKeyLock'
    | 'ApplyRunViewRowDelta'
>;

/** A row delta as `LocalCacheManager` serializes it for `ApplyRunViewRowDelta`. */
interface PB17RowDelta {
    upsertedRows: Array<Record<string, unknown>>;
    deletedPrimaryKeys: Array<Record<string, unknown>>;
}

/** Builds a fresh, empty in-memory L2 (string values per key, plus a hash per row-delta slot). */
export function CreatePB17MockL2(): PB17MockL2 {
    const l2Store = new Map<string, string>();
    const l2HashStore = new Map<string, Map<string, string>>();
    const fullKey = (k: string, cat?: string): string => `${cat ?? 'default'}:${k}`;

    const getItem = async <T = unknown>(k: string, cat?: string): Promise<T | null> => {
        const fk = fullKey(k, cat);
        const h = l2HashStore.get(fk);
        if (h) {
            const rows: unknown[] = [];
            for (const v of h.values()) {
                rows.push(JSON.parse(v));
            }
            return { results: rows, rowCount: rows.length, maxUpdatedAt: '2026-01-01T00:00:00.000Z' } as unknown as T;
        }
        const raw = l2Store.get(fk);
        return raw ? (JSON.parse(raw) as T) : null;
    };

    return {
        SharesReferences: false,
        SupportsCrossProcessPersistence: true,
        SharedAcrossProcesses: true,
        OnCacheChanged: (): (() => void) => () => {},
        OnReconciliationRequired: (): (() => void) => () => {},
        GetItem: getItem,
        GetItems: async <T = unknown>(keys: string[], cat?: string): Promise<Map<string, T | null>> => {
            const out = new Map<string, T | null>();
            for (const k of keys) {
                out.set(k, await getItem<T>(k, cat));
            }
            return out;
        },
        SetItem: async <T>(k: string, val: T, cat?: string): Promise<void> => {
            l2Store.set(fullKey(k, cat), JSON.stringify(val));
        },
        Remove: async (k: string, cat?: string): Promise<void> => {
            l2Store.delete(fullKey(k, cat));
            l2HashStore.delete(fullKey(k, cat));
        },
        ClearCategory: async (cat: string): Promise<void> => {
            const prefix = `${cat}:`;
            for (const k of [...l2Store.keys()]) {
                if (k.startsWith(prefix)) l2Store.delete(k);
            }
        },
        ClearCategoryChecked: async (): Promise<{ Ok: boolean }> => ({ Ok: true }),
        GetCategoryKeys: async (cat: string): Promise<string[]> => {
            const prefix = `${cat}:`;
            return [...l2Store.keys()].filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length));
        },
        GetIndexGroupKeys: async (): Promise<string[]> => [],
        WithKeyLock: async <T>(_lockKey: string, _category: string, work: () => Promise<T>): Promise<T> => work(),
        ApplyRunViewRowDelta: async (fp: string, rawDeltaJson: string): Promise<boolean> => {
            const fk = fullKey(fp, 'RunViewCache');
            let h = l2HashStore.get(fk);
            if (!h) {
                h = new Map<string, string>();
                l2HashStore.set(fk, h);
            }
            const delta = JSON.parse(rawDeltaJson) as PB17RowDelta;
            for (const r of delta.upsertedRows) {
                h.set(String(r.ID), JSON.stringify(r));
            }
            for (const d of delta.deletedPrimaryKeys) {
                h.delete(String(d.ID));
            }
            return true;
        },
    } satisfies PB17MockL2;
}
