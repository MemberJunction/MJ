import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AppContext } from '../types.js';

const h = vi.hoisted(() => ({
    search: vi.fn(),
    previewSearch: vi.fn(),
    logError: vi.fn(),
    requireSystemUserCalls: 0,
}));

vi.mock('type-graphql', () => {
    const noop = () => () => undefined;
    return {
        Resolver: noop,
        Mutation: noop,
        Arg: noop,
        Ctx: noop,
        Float: class {},
        Field: noop,
        ObjectType: noop,
        InputType: noop,
    };
});

vi.mock('../directives/RequireSystemUser.js', () => ({
    RequireSystemUser: () => () => {
        h.requireSystemUserCalls++;
    },
}));

vi.mock('../generic/ResolverBase.js', () => ({
    ResolverBase: class {},
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return { ...actual, LogError: h.logError };
});

vi.mock('@memberjunction/search-engine', () => ({
    SearchEngine: {
        Instance: {
            Search: h.search,
            PreviewSearch: h.previewSearch,
        },
    },
}));

vi.mock('../resolvers/SearchKnowledgeResolver.js', () => ({
    SearchKnowledgeResult: class {},
    SearchKnowledgeResultItem: class {},
    SearchScoreBreakdown: class {},
    SearchFiltersInput: class {},
}));

import { SearchKnowledgeSystemUserResolver } from '../resolvers/SearchKnowledgeSystemUserResolver.js';

const mockSearchResult = {
    Success: true,
    Results: [
        {
            ID: 'r1',
            EntityName: 'MJ: Users',
            EntityDisplayName: 'Users',
            RecordID: 'u1',
            SourceType: 'entity',
            ResultType: 'record',
            Title: 'Alice',
            Snippet: 'Alice Smith',
            Score: 0.95,
            ScoreBreakdown: { Vector: 0.9, FullText: 0.95 },
            Tags: ['vip'],
            EntityIcon: 'fa-user',
            RecordName: 'Alice',
            MatchedAt: '2026-01-01T00:00:00.000Z',
            RawMetadata: '{}',
            ProviderId: 'p1',
            ProviderLabel: 'Entity',
            ProviderIcon: 'fa-db',
        },
    ],
    TotalCount: 1,
    ElapsedMs: 12,
    SourceCounts: { Vector: 1, FullText: 0, Entity: 1, Storage: 0 },
    Providers: [
        { ID: 'p1', Name: 'EntitySearch', DisplayName: 'Entity Search', Icon: 'fa-db', SourceType: 'entity', Priority: 1 },
    ],
    ErrorMessage: undefined,
};

function sysCtx(isSystemUser = true, userRecord: unknown = { ID: 'sys-1' }): AppContext {
    return {
        userPayload: { email: 'sys@example.com', sessionId: 's1', isSystemUser, userRecord },
    } as unknown as AppContext;
}

describe('SearchKnowledgeSystemUserResolver', () => {
    let resolver: SearchKnowledgeSystemUserResolver;

    beforeEach(() => {
        resolver = new SearchKnowledgeSystemUserResolver();
        vi.clearAllMocks();
        h.search.mockResolvedValue(mockSearchResult);
        h.previewSearch.mockResolvedValue(mockSearchResult);
    });

    it('attaches @RequireSystemUser decorator on both mutations', () => {
        expect(h.requireSystemUserCalls).toBe(2);
    });

    it('refuses missing context, non-system user, or missing userRecord without calling SearchEngine', async () => {
        const cases: AppContext[] = [
            undefined as unknown as AppContext,
            {} as AppContext,
            sysCtx(false, { ID: 'normal-1' }),
            sysCtx(true, null),
        ];

        for (const ctx of cases) {
            const s = await resolver.SearchKnowledgeAsSystemUser('test', 10, undefined, 0.5, ctx);
            expect(s.Success).toBe(false);
            expect(s.ErrorMessage).toBe('Unable to determine system user');

            const p = await resolver.PreviewSearchAsSystemUser('test', 8, ctx);
            expect(p.Success).toBe(false);
            expect(p.ErrorMessage).toBe('Unable to determine system user');
        }
        expect(h.search).not.toHaveBeenCalled();
        expect(h.previewSearch).not.toHaveBeenCalled();
    });

    it('delegates SearchKnowledgeAsSystemUser with filters and maps result', async () => {
        const filters = { EntityNames: ['MJ: Users'], SourceTypes: ['entity'], Tags: ['vip'] };
        const res = await resolver.SearchKnowledgeAsSystemUser('alice', 5, filters as never, 0.7, sysCtx());

        expect(h.search).toHaveBeenCalledWith(
            { Query: 'alice', MaxResults: 5, MinScore: 0.7, Filters: filters },
            { ID: 'sys-1' }
        );
        expect(res.Success).toBe(true);
        expect(res.TotalCount).toBe(1);
        expect(res.Results[0].Title).toBe('Alice');
        expect(res.Providers).toHaveLength(1);
    });

    it('delegates PreviewSearchAsSystemUser and maps result', async () => {
        const res = await resolver.PreviewSearchAsSystemUser('alice', 4, sysCtx());

        expect(h.previewSearch).toHaveBeenCalledWith('alice', 4, { ID: 'sys-1' });
        expect(res.Success).toBe(true);
        expect(res.Results).toHaveLength(1);
    });

    it('catches engine errors and returns structured error result', async () => {
        h.search.mockRejectedValueOnce(new Error('search down'));
        const res = await resolver.SearchKnowledgeAsSystemUser('alice', 5, undefined, undefined, sysCtx());

        expect(res.Success).toBe(false);
        expect(res.ErrorMessage).toBe('search down');
        expect(res.Results).toEqual([]);
        expect(h.logError).toHaveBeenCalled();
    });
});
