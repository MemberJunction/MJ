/**
 * An in-place upsert that replaces the row holding the slot's newest `__mj_UpdatedAt` used to force
 * a rescan of every row for the new stamp, even when the replacement is as new or newer — which is
 * every ordinary save, since a save moves `__mj_UpdatedAt` forward. The rescan is needed only when the
 * replacement is older (or carries no stamp) or the row is removed: then the newest stamp may now be
 * on some other row.
 */
import { describe, test, expect, vi, afterEach } from 'vitest';
import { LocalCacheManager } from '../generic/localCacheManager';
import { CompositeKey, KeyValuePair } from '../generic/compositeKey';
import { RunViewParams } from '../views/runView';
import { MockCacheStorageProvider } from './mocks/MockCacheStorageProvider';
import { GetGlobalObjectStore } from '@memberjunction/global';

const FINGERPRINT = 'Stamp Entity|||||||';
const PARAMS: RunViewParams = { EntityName: 'Stamp Entity' };
const ROWS = 500;

type Row = { ID: string; Name: string; __mj_UpdatedAt: string };

function keyOf(id: string): CompositeKey {
    return CompositeKey.FromKeyValuePairs([new KeyValuePair('ID', id)]);
}

/** `row-0` holds the newest stamp; every other row is a day older. */
function makeRows(): Row[] {
    return Array.from({ length: ROWS }, (_, i) => ({
        ID: `row-${i}`,
        Name: `Row ${i}`,
        __mj_UpdatedAt: i === 0 ? '2026-01-05T00:00:00.000Z' : '2026-01-04T00:00:00.000Z',
    }));
}

async function primedCache(): Promise<LocalCacheManager> {
    const g = GetGlobalObjectStore();
    delete g['___SINGLETON__LocalCacheManager'];
    const mgr = LocalCacheManager.Instance;
    await mgr.Initialize(new MockCacheStorageProvider(), { enabled: true, maxSizeBytes: 50 * 1024 * 1024, defaultTTLMs: 5 * 60 * 1000, evictionPolicy: 'lru' });
    await mgr.SetRunViewResult(FINGERPRINT, PARAMS, makeRows(), '2026-01-05T00:00:00.000Z');
    return mgr;
}

/** How many rows `MaxUpdatedAtOfRows` was asked to scan, in total, while `fn` ran. */
async function rowsScannedForMax(fn: () => Promise<unknown>): Promise<number> {
    const spy = vi.spyOn(LocalCacheManager, 'MaxUpdatedAtOfRows');
    try {
        await fn();
        return spy.mock.calls.reduce((n, [rows]) => n + rows.length, 0);
    } finally {
        spy.mockRestore();
    }
}

describe('ApplyRowChanges slot stamp when the newest row is replaced', () => {
    afterEach(() => vi.restoreAllMocks());

    test('a save that keeps or advances the newest stamp does not rescan the slot', async () => {
        const mgr = await primedCache();
        const scanned = await rowsScannedForMax(() =>
            mgr.ApplyRowChanges(FINGERPRINT, [{ Key: keyOf('row-0'), Row: { ID: 'row-0', Name: 'Renamed', __mj_UpdatedAt: '2026-01-06T00:00:00.000Z' } }], '2026-01-06T00:00:00.000Z')
        );
        expect(scanned).toBeLessThan(ROWS);
        expect((await mgr.GetRunViewResult(FINGERPRINT))?.maxUpdatedAt).toBe('2026-01-06T00:00:00.000Z');
    });

    test('a replacement with the same stamp keeps the slot stamp without a rescan', async () => {
        const mgr = await primedCache();
        const scanned = await rowsScannedForMax(() =>
            mgr.ApplyRowChanges(FINGERPRINT, [{ Key: keyOf('row-0'), Row: { ID: 'row-0', Name: 'Renamed', __mj_UpdatedAt: '2026-01-05T00:00:00.000Z' } }], '2026-01-05T00:00:00.000Z')
        );
        expect(scanned).toBeLessThan(ROWS);
        expect((await mgr.GetRunViewResult(FINGERPRINT))?.maxUpdatedAt).toBe('2026-01-05T00:00:00.000Z');
    });

    test('a replacement with an older stamp rescans, so the slot stamp falls to the next-newest row', async () => {
        const mgr = await primedCache();
        await mgr.ApplyRowChanges(FINGERPRINT, [{ Key: keyOf('row-0'), Row: { ID: 'row-0', Name: 'Backdated', __mj_UpdatedAt: '2026-01-01T00:00:00.000Z' } }], '2026-01-01T00:00:00.000Z');
        expect((await mgr.GetRunViewResult(FINGERPRINT))?.maxUpdatedAt).toBe('2026-01-04T00:00:00.000Z');
    });

    test('removing the newest row rescans, so the slot stamp falls to the next-newest row', async () => {
        const mgr = await primedCache();
        await mgr.ApplyRowChanges(FINGERPRINT, [{ Key: keyOf('row-0'), Row: null }], '2026-01-05T00:00:00.000Z');
        expect((await mgr.GetRunViewResult(FINGERPRINT))?.maxUpdatedAt).toBe('2026-01-04T00:00:00.000Z');
    });
});
