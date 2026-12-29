import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => {
    class MockBaseEngine {
        public GetStateCensus() {
            return {
                EngineClass: this.constructor.name,
                Loaded: true,
                PermissionConstrained: false,
                Properties: [],
                Derived: {},
            };
        }
    }
    return {
        getStats: vi.fn(),
        getAllEntries: vi.fn(),
        getAllEngines: vi.fn(),
        requireSystemUserCalls: 0,
        MockBaseEngine,
    };
});

vi.mock('type-graphql', () => {
    const noop = () => () => undefined;
    return {
        Resolver: noop,
        Query: noop,
        Arg: noop,
        Field: noop,
        Float: class {},
        Int: class {},
        ObjectType: noop,
    };
});

vi.mock('../directives/index.js', () => ({
    RequireSystemUser: () => () => {
        h.requireSystemUserCalls++;
    },
}));

vi.mock('@memberjunction/core', () => ({
    BaseEngine: h.MockBaseEngine,
    BaseEngineRegistry: {
        Instance: {
            GetAllEngines: h.getAllEngines,
        },
    },
    LocalCacheManager: {
        Instance: {
            GetStats: h.getStats,
            GetAllEntries: h.getAllEntries,
        },
    },
}));

import { CacheStatsResolver } from '../resolvers/CacheStatsResolver.js';

describe('CacheStatsResolver', () => {
    let resolver: CacheStatsResolver;

    beforeEach(() => {
        resolver = new CacheStatsResolver();
        vi.clearAllMocks();
        h.getStats.mockReturnValue({
            totalEntries: 10,
            totalSizeBytes: 2048,
            byType: {
                dataset: { count: 2, sizeBytes: 512 },
                runview: { count: 6, sizeBytes: 1280 },
                runquery: { count: 2, sizeBytes: 256 },
            },
            oldestEntry: 1000,
            newestEntry: 5000,
            hits: 75,
            misses: 25,
        });
        h.getAllEntries.mockReturnValue([]);
        h.getAllEngines.mockReturnValue([]);
    });

    it('guards all three queries with @RequireSystemUser', () => {
        expect(h.requireSystemUserCalls).toBe(3);
    });

    it('computes CacheStats including hit rate and zero-division safety', () => {
        const stats = resolver.CacheStats();
        expect(stats.TotalEntries).toBe(10);
        expect(stats.TotalSizeBytes).toBe(2048);
        expect(stats.HitRate).toBe(75);
        expect(stats.ByType.map((b) => b.Type)).toEqual(['dataset', 'runview', 'runquery']);

        h.getStats.mockReturnValueOnce({
            totalEntries: 0,
            totalSizeBytes: 0,
            byType: {
                dataset: { count: 0, sizeBytes: 0 },
                runview: { count: 0, sizeBytes: 0 },
                runquery: { count: 0, sizeBytes: 0 },
            },
            oldestEntry: 0,
            newestEntry: 0,
            hits: 0,
            misses: 0,
        });
        expect(resolver.CacheStats().HitRate).toBe(0);
    });

    it('aggregates and sorts runview entity breakdown in CacheStatsDetail', () => {
        h.getAllEntries.mockReturnValueOnce([
            { type: 'runview', name: 'MJ: Users', sizeBytes: 100, accessCount: 2 },
            { type: 'runview', name: 'MJ: AI Agents', sizeBytes: 300, accessCount: 5 },
            { type: 'runview', name: 'MJ: Users', sizeBytes: 200, accessCount: 3 },
            { type: 'dataset', name: 'IgnoredDataset', sizeBytes: 999, accessCount: 9 },
        ]);

        const detail = resolver.CacheStatsDetail();
        expect(detail.EntityBreakdown).toEqual([
            { EntityName: 'MJ: Users', EntryCount: 2, TotalSizeBytes: 300, TotalAccessCount: 5 },
            { EntityName: 'MJ: AI Agents', EntryCount: 1, TotalSizeBytes: 300, TotalAccessCount: 5 },
        ]);
    });

    it('returns sorted EngineStateCensus excluding non-BaseEngine entries and supports filtering', () => {
        class BetaEngine extends h.MockBaseEngine {
            public override GetStateCensus() {
                return {
                    EngineClass: 'BetaEngine',
                    Loaded: true,
                    PermissionConstrained: false,
                    Properties: [{ PropertyName: 'items', EntityName: 'MJ: Items', RowCount: 5, MaxUpdatedAt: null, IdentityHash: 'h1', LoadedSuccessfully: true, PermissionDenied: false }],
                    Derived: { indexSize: 5 },
                };
            }
        }
        class AlphaEngine extends h.MockBaseEngine {
            public override GetStateCensus() {
                return { EngineClass: 'AlphaEngine', Loaded: false, PermissionConstrained: true, Properties: [], Derived: {} };
            }
        }
        h.getAllEngines.mockReturnValue([new BetaEngine(), { notAnEngine: true }, new AlphaEngine()]);

        const all = resolver.EngineStateCensus();
        expect(all.map((e) => e.EngineClass)).toEqual(['AlphaEngine', 'BetaEngine']);

        const filtered = resolver.EngineStateCensus('BetaEngine');
        expect(filtered).toHaveLength(1);
        expect(filtered[0].Derived).toEqual([{ Name: 'indexSize', Value: 5 }]);
    });
});
