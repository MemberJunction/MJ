import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
    getAvailableProviders: vi.fn(),
}));

vi.mock('type-graphql', () => {
    const noop = () => () => undefined;
    return {
        Resolver: noop,
        Query: noop,
        Field: noop,
        ObjectType: noop,
    };
});

vi.mock('@memberjunction/search-engine', () => ({
    BaseSearchProvider: {
        GetAvailableProviders: h.getAvailableProviders,
    },
}));

import { AvailableSearchProvidersResolver, AvailableSearchProviderGQL } from '../resolvers/AvailableSearchProvidersResolver.js';

describe('AvailableSearchProvidersResolver', () => {
    let resolver: AvailableSearchProvidersResolver;

    beforeEach(() => {
        resolver = new AvailableSearchProvidersResolver();
        vi.clearAllMocks();
    });

    it('maps registered providers to GraphQL DTOs', () => {
        h.getAvailableProviders.mockReturnValueOnce([
            { DriverClass: 'VectorSearchProvider', SourceType: 'vector' },
            { DriverClass: 'FullTextSearchProvider', SourceType: 'fulltext' },
        ]);

        const result = resolver.AvailableSearchProviders();
        expect(result).toHaveLength(2);
        expect(result[0]).toBeInstanceOf(AvailableSearchProviderGQL);
        expect(result).toEqual([
            { DriverClass: 'VectorSearchProvider', SourceType: 'vector' },
            { DriverClass: 'FullTextSearchProvider', SourceType: 'fulltext' },
        ]);
    });

    it('returns an empty array when no providers are registered', () => {
        h.getAvailableProviders.mockReturnValueOnce([]);
        expect(resolver.AvailableSearchProviders()).toEqual([]);
    });
});
