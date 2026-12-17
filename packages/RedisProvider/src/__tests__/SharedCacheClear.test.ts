import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
    publishSpy: vi.fn(),
    pingSpy: vi.fn(),
    getCategoryKeysSpy: vi.fn(),
    clearCategoryCheckedSpy: vi.fn(),
    removeSpy: vi.fn(),
    disconnectSpy: vi.fn(),
}));

vi.mock('../RedisLocalStorageProvider.js', () => ({
    RedisLocalStorageProvider: class MockRedisLocalStorageProvider {
        public Ping = mocks.pingSpy;
        public GetCategoryKeys = mocks.getCategoryKeysSpy;
        public ClearCategoryChecked = mocks.clearCategoryCheckedSpy;
        public Remove = mocks.removeSpy;
        public PublishMessage = mocks.publishSpy;
        public Disconnect = mocks.disconnectSpy;
    },
}));

import {
    ClearSharedCacheCategories,
    ENTITY_INVALIDATION_FANOUT_CHANNEL,
    PublishEntityInvalidationNotices,
} from '../SharedCacheClear.js';

describe('SharedCacheClear entity invalidation fan-out (Decision 5)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.pingSpy.mockResolvedValue(true);
        mocks.getCategoryKeysSpy.mockResolvedValue([]);
        mocks.clearCategoryCheckedSpy.mockResolvedValue({ Ok: true });
        mocks.removeSpy.mockResolvedValue(undefined);
        mocks.disconnectSpy.mockResolvedValue(undefined);
    });

    it('publishes deduplicated entity invalidation notices during ClearSharedCacheCategories', async () => {
        await ClearSharedCacheCategories({
            Connection: { url: 'redis://localhost:6379', keyPrefix: 'mj' },
            Categories: ['RunViewCache'],
            IncludeMetadataSnapshot: false,
            MutatedEntityNames: ['MJ: AI Agents', 'mj: ai agents', 'MJ: AI Prompts', '   '],
        });

        expect(mocks.publishSpy).toHaveBeenCalledTimes(2);
        const [firstChannel, firstBody] = mocks.publishSpy.mock.calls[0] as [string, string];
        const [secondChannel, secondBody] = mocks.publishSpy.mock.calls[1] as [string, string];
        expect(firstChannel).toBe(ENTITY_INVALIDATION_FANOUT_CHANNEL);
        expect(secondChannel).toBe(ENTITY_INVALIDATION_FANOUT_CHANNEL);
        expect(JSON.parse(firstBody)).toMatchObject({
            entityName: 'MJ: AI Agents',
            primaryKeyValues: null,
            action: 'save',
            originSessionId: null,
        });
        expect(JSON.parse(secondBody)).toMatchObject({
            entityName: 'MJ: AI Prompts',
            primaryKeyValues: null,
            action: 'save',
        });
        expect(mocks.disconnectSpy).toHaveBeenCalledTimes(1);
    });

    it('does not publish entity invalidations on DryRun', async () => {
        await ClearSharedCacheCategories({
            Connection: { url: 'redis://localhost:6379', keyPrefix: 'mj' },
            Categories: ['RunViewCache'],
            IncludeMetadataSnapshot: false,
            DryRun: true,
            MutatedEntityNames: ['MJ: AI Agents'],
        });

        expect(mocks.publishSpy).not.toHaveBeenCalled();
    });

    it('PublishEntityInvalidationNotices publishes directly and returns count', async () => {
        const count = await PublishEntityInvalidationNotices(
            { url: 'redis://localhost:6379', keyPrefix: 'mj' },
            ['MJ: Application Settings', 'MJ: Dashboards'],
        );
        expect(count).toBe(2);
        expect(mocks.publishSpy).toHaveBeenCalledTimes(2);
        expect(mocks.disconnectSpy).toHaveBeenCalledTimes(1);
    });
});
