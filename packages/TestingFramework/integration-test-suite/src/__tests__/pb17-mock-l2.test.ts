/**
 * PB17 times `LocalCacheManager.ApplyRowChanges` on a `TwoTierCacheStorageProvider` over an in-memory L2.
 * `LocalCacheManager` runs that rewrite inside `WithKeyLock(key, category, work)`; a mock that took
 * `(key, work)` received the category string as `work`, threw "fn is not a function", and every delta
 * fell back to invalidating the slot — so PB17 timed the fallback and logged one error per delta.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { CompositeKey, LocalCacheManager, type CachedRunViewData } from '@memberjunction/core';
import { TwoTierCacheStorageProvider, type RedisLocalStorageProvider } from '@memberjunction/redis-provider';
import { CreatePB17MockL2 } from '../checks/pb17-mock-l2';

class TestLocalCacheManager extends LocalCacheManager {
    public constructor() {
        super();
    }
}

const FP = 'MJ: Action Categories|_|_|0|0|pb17-test';
const ROW_ID = '00000000-0000-0000-0002-000000000001';

async function primedCache(): Promise<{ lcm: TestLocalCacheManager; twoTier: TwoTierCacheStorageProvider }> {
    const twoTier = new TwoTierCacheStorageProvider(CreatePB17MockL2() as RedisLocalStorageProvider);
    const lcm = new TestLocalCacheManager();
    await lcm.Initialize(twoTier, { maxSizeBytes: 8 * 1024 * 1024 });
    const rows = [
        { ID: ROW_ID, Name: 'Row 1', __mj_UpdatedAt: '2026-01-01T00:00:00.000Z' },
        { ID: '00000000-0000-0000-0002-000000000002', Name: 'Row 2', __mj_UpdatedAt: '2026-01-01T00:00:00.000Z' },
    ];
    await lcm.SetRunViewResult(FP, { EntityName: 'MJ: Action Categories', ExtraFilter: '' }, rows, '2026-01-01T00:00:00.000Z', undefined, 2);
    return { lcm, twoTier };
}

describe('PB17 mock L2', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('lets LocalCacheManager apply a row change in place instead of invalidating the slot', async () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const { lcm, twoTier } = await primedCache();

        const applied = await lcm.ApplyRowChanges(
            FP,
            [{ Key: CompositeKey.FromID(ROW_ID), Row: { ID: ROW_ID, Name: 'Updated', __mj_UpdatedAt: '2026-01-02T00:00:00.000Z' } }],
            '2026-01-02T00:00:00.000Z'
        );

        expect(applied).toBe(true);
        const slot = await twoTier.GetItem<CachedRunViewData>(FP, 'RunViewCache');
        expect(slot?.results.find((r) => r.ID === ROW_ID)?.Name).toBe('Updated');
        expect(errorSpy).not.toHaveBeenCalled();
    });

    it('runs WithKeyLock work passed as the third argument, as the provider contract declares', async () => {
        const mock = CreatePB17MockL2();
        await expect(mock.WithKeyLock('k', 'RunViewCache', async () => 42)).resolves.toBe(42);
    });
});
