import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockRunViewsFn } = vi.hoisted(() => ({
    mockRunViewsFn: vi.fn(),
}));

vi.mock('@memberjunction/core', async () => {
    const actual = await vi.importActual<typeof import('@memberjunction/core')>('@memberjunction/core');
    class MockRunView {
        public static FromMetadataProvider(): MockRunView {
            return new MockRunView();
        }
        RunViews = mockRunViewsFn;
    }
    return {
        ...actual,
        RunView: MockRunView,
        LogStatus: vi.fn(),
        LogError: vi.fn(),
    };
});

import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    ApplyEntityAffinity,
    ComputeEntityAffinityScores,
    EMPTY_AFFINITY_PROFILE,
    EXACT_LEXICAL_MATCH_THRESHOLD,
    MAX_AFFINITY_BOOST,
    NON_EXACT_AFFINITY_CEILING,
    UserEntityAffinityProfile,
    UserEntityAffinityService,
} from '../generic/UserEntityAffinity';
import type { SearchResultItem } from '../generic/search.types';

const NOW_MS = Date.parse('2026-12-31T12:00:00Z');
const DAY_MS = 24 * 60 * 60 * 1000;

function makeItem(overrides: Partial<SearchResultItem> & { EntityName: string; RecordID: string }): SearchResultItem {
    return {
        ID: overrides.ID ?? overrides.RecordID,
        EntityName: overrides.EntityName,
        RecordID: overrides.RecordID,
        SourceType: overrides.SourceType ?? 'entity',
        ResultType: overrides.ResultType ?? 'entity-record',
        Title: overrides.Title ?? overrides.RecordID,
        Snippet: overrides.Snippet ?? '',
        Score: overrides.Score ?? 0.8,
        ScoreBreakdown: overrides.ScoreBreakdown ?? { Entity: 0.8 },
        Tags: [],
        MatchedAt: new Date(NOW_MS),
    };
}

function makeProvider(readableEntities: string[] = ['MJ: User Record Logs', 'MJ: User Favorites']): IMetadataProvider {
    const readable = new Set(readableEntities.map(e => e.toLowerCase()));
    return {
        EntityByName: (name: string) => {
            if (!readable.has(name.toLowerCase())) return undefined;
            return {
                ID: `entity-${name.toLowerCase()}`,
                Name: name,
                GetUserPermisions: () => ({ CanRead: true }),
            };
        },
        EntityByID: (id: string) => {
            if (id === 'ent-people') return { ID: 'ent-people', Name: 'People' };
            return undefined;
        },
        Entities: [],
    } as unknown as IMetadataProvider;
}

describe('UserEntityAffinity', () => {
    beforeEach(() => {
        mockRunViewsFn.mockReset();
    });

    describe('ComputeEntityAffinityScores', () => {
        it('returns empty map when user has no record logs or favorites', () => {
            const scores = ComputeEntityAffinityScores([], [], NOW_MS);
            expect(scores.size).toBe(0);
        });

        it('applies recency decay so recent MRU activity scores higher than stale activity', () => {
            const scores = ComputeEntityAffinityScores(
                [
                    { Entity: 'People', TotalCount: 5, LatestAt: new Date(NOW_MS - 1 * DAY_MS) },
                    { Entity: 'AI Models', TotalCount: 5, LatestAt: new Date(NOW_MS - 45 * DAY_MS) },
                ],
                [],
                NOW_MS
            );

            expect(scores.get('people')).toBeGreaterThan(scores.get('ai models') ?? 0);
            expect(scores.get('people')).toBeLessThanOrEqual(1);
            expect(scores.get('ai models')).toBeGreaterThan(0);
        });

        it('combines MRU frequency and Favorites into bounded [0, 1] entity scores', () => {
            const scores = ComputeEntityAffinityScores(
                [
                    { Entity: 'People', TotalCount: 25, LatestAt: new Date(NOW_MS) },
                    { Entity: 'Companies', TotalCount: 2, LatestAt: new Date(NOW_MS - 7 * DAY_MS) },
                ],
                [
                    { Entity: 'People', __mj_CreatedAt: new Date(NOW_MS) },
                    { Entity: 'People', __mj_CreatedAt: new Date(NOW_MS - 2 * DAY_MS) },
                ],
                NOW_MS
            );

            expect(scores.get('people')).toBeCloseTo(1.0, 5);
            expect(scores.get('companies')).toBeGreaterThan(0);
            expect(scores.get('companies')).toBeLessThan(0.5);
        });

        it('prevents a single accidental record click from saturating to 100% affinity', () => {
            const scores = ComputeEntityAffinityScores(
                [{ Entity: 'People', TotalCount: 1, LatestAt: new Date(NOW_MS) }],
                [],
                NOW_MS
            );

            expect(scores.get('people')).toBeGreaterThan(0);
            expect(scores.get('people')).toBeLessThanOrEqual(0.25);
        });

        it('falls back to EntityID resolution when virtual Entity name is omitted', () => {
            const scores = ComputeEntityAffinityScores(
                [{ EntityID: 'ent-people', TotalCount: 10, LatestAt: new Date(NOW_MS) }],
                [],
                NOW_MS,
                id => (id === 'ent-people' ? 'People' : undefined)
            );

            expect(scores.get('people')).toBeGreaterThan(0);
        });
    });

    describe('ApplyEntityAffinity', () => {
        it('returns results unchanged when affinity profile is empty or absent', () => {
            const items = [
                makeItem({ EntityName: 'AI Models', RecordID: '1', Score: 0.8 }),
                makeItem({ EntityName: 'People', RecordID: '2', Score: 0.78 }),
            ];

            expect(ApplyEntityAffinity(items, EMPTY_AFFINITY_PROFILE)).toBe(items);
            expect(ApplyEntityAffinity(items, null)).toBe(items);
            expect(ApplyEntityAffinity(items, undefined)).toBe(items);
        });

        it('gives a tasteful bounded boost (<= +10%) to break ties and near-ties for preferred entities', () => {
            const profile: UserEntityAffinityProfile = {
                EntityScores: new Map([['people', 1.0]]),
                LoadedAt: NOW_MS,
            };
            const items = [
                makeItem({ EntityName: 'Companies', RecordID: 'c1', Score: 0.80, ScoreBreakdown: { Entity: 0.78 } }),
                makeItem({ EntityName: 'People', RecordID: 'p1', Score: 0.76, ScoreBreakdown: { Entity: 0.76 } }),
            ];

            const boosted = ApplyEntityAffinity(items, profile);
            // People: 0.76 * 1.10 = 0.836 > Companies: 0.80
            expect(boosted.map(r => r.RecordID)).toEqual(['p1', 'c1']);
            expect(boosted[0].Score).toBeCloseTo(0.76 * (1 + MAX_AFFINITY_BOOST), 6);
            expect(boosted[0].ScoreBreakdown.EntityAffinity).toBe(1);
            expect(boosted[1].ScoreBreakdown.EntityAffinity).toBeUndefined();
        });

        it('breaks ties at Score = 1.0 cleanly WITHOUT rescaling unrelated results on the page (Opus Finding #6)', () => {
            const profile: UserEntityAffinityProfile = {
                EntityScores: new Map([['people', 1.0]]),
                LoadedAt: NOW_MS,
            };
            const items = [
                makeItem({ EntityName: 'Companies', RecordID: 'c1', Score: 1.0, ScoreBreakdown: { Vector: 0.75 } }),
                makeItem({ EntityName: 'People', RecordID: 'p1', Score: 1.0, ScoreBreakdown: { Entity: 0.78 } }),
                makeItem({ EntityName: 'Tasks', RecordID: 't1', Score: 0.72, ScoreBreakdown: { Entity: 0.72 } }),
            ];

            const boosted = ApplyEntityAffinity(items, profile);
            expect(boosted.map(r => r.RecordID)).toEqual(['p1', 'c1', 't1']);
            expect(boosted[0].Score).toBeCloseTo(1.0, 6);
            // Unrelated items keep their exact original scores (not knocked down by ~9%)
            expect(boosted[1].Score).toBeCloseTo(1.0, 6);
            expect(boosted[2].Score).toBeCloseTo(0.72, 6);
            for (let i = 1; i < boosted.length; i++) {
                expect(boosted[i].Score).toBeLessThanOrEqual(boosted[i - 1].Score);
            }
        });

        it('honors ReRanker calibrated scores without forcing exact matches to 0.95 (Opus Finding #2)', () => {
            const profile: UserEntityAffinityProfile = {
                EntityScores: new Map([['companies', 1.0]]),
                LoadedAt: NOW_MS,
            };
            // Re-ranker demoted an exact entity match to 0.20 while keeping 'd' at 0.90
            const items = [
                makeItem({ EntityName: 'Docs', RecordID: 'd', Score: 0.90, ScoreBreakdown: { Vector: 0.80, ReRank: 0.90 } }),
                makeItem({ EntityName: 'People', RecordID: 'henri', Score: 0.20, ScoreBreakdown: { Entity: 0.98, ReRank: 0.20 } }),
            ];

            const boosted = ApplyEntityAffinity(items, profile);
            expect(boosted.map(r => r.RecordID)).toEqual(['d', 'henri']);
            expect(boosted[0].Score).toBeCloseTo(0.90, 6);
            expect(boosted[1].Score).toBeCloseTo(0.20, 6);
            // Strictly non-increasing scores
            expect(boosted[1].Score).toBeLessThanOrEqual(boosted[0].Score);
        });

        it('NEVER pushes a non-exact favorite entity above an exact lexical match (>= 0.95)', () => {
            const profile: UserEntityAffinityProfile = {
                EntityScores: new Map([['inbox threads', 1.0]]),
                LoadedAt: NOW_MS,
            };
            const items = [
                makeItem({
                    EntityName: 'People',
                    RecordID: 'henri',
                    Score: 0.98,
                    ScoreBreakdown: { Entity: 0.98 },
                }),
                makeItem({
                    EntityName: 'Inbox Threads',
                    RecordID: 'thread-1',
                    Score: 0.88,
                    ScoreBreakdown: { Entity: 0.80 },
                }),
            ];

            const boosted = ApplyEntityAffinity(items, profile);
            expect(boosted[0].RecordID).toBe('henri');
            expect(boosted[0].Score).toBeGreaterThanOrEqual(EXACT_LEXICAL_MATCH_THRESHOLD);
            expect(boosted[1].RecordID).toBe('thread-1');
            expect(boosted[1].Score).toBeLessThanOrEqual(NON_EXACT_AFFINITY_CEILING);
            expect(boosted[1].Score).toBeLessThan(boosted[0].Score);
        });

        it('does NOT overcome a large relevance gap on non-exact items (keeps boost subtle)', () => {
            const profile: UserEntityAffinityProfile = {
                EntityScores: new Map([['notes', 1.0]]),
                LoadedAt: NOW_MS,
            };
            const items = [
                makeItem({ EntityName: 'People', RecordID: 'p1', Score: 0.85, ScoreBreakdown: { Entity: 0.85 } }),
                makeItem({ EntityName: 'Notes', RecordID: 'n1', Score: 0.45, ScoreBreakdown: { Entity: 0.45 } }),
            ];

            const boosted = ApplyEntityAffinity(items, profile);
            // Notes: 0.45 * 1.10 = 0.495 << 0.85
            expect(boosted.map(r => r.RecordID)).toEqual(['p1', 'n1']);
        });
    });

    describe('UserEntityAffinityService (caching, isolation, batching, degradation)', () => {
        const userA = { ID: 'user-aaa-111', Name: 'Alice', Email: 'a@test.com' } as UserInfo;
        const userB = { ID: 'user-bbb-222', Name: 'Bob', Email: 'b@test.com' } as UserInfo;

        it('loads MRU and Favorites in ONE batched RunViews call and caches per user', async () => {
            const service = new UserEntityAffinityService();
            const provider = makeProvider();
            mockRunViewsFn.mockResolvedValue([
                { Success: true, Results: [{ Entity: 'People', TotalCount: 12, LatestAt: new Date() }] },
                { Success: true, Results: [{ Entity: 'People', __mj_CreatedAt: new Date() }] },
            ]);

            const first = await service.GetProfileForUser(userA, provider);
            const second = await service.GetProfileForUser(userA, provider);

            expect(mockRunViewsFn).toHaveBeenCalledTimes(1);
            const queriedEntities = (mockRunViewsFn.mock.calls[0][0] as Array<{ EntityName: string }>).map(p => p.EntityName);
            expect(queriedEntities).toEqual(['MJ: User Record Logs', 'MJ: User Favorites']);
            expect(mockRunViewsFn.mock.calls[0][1]).toBe(userA);
            expect(first.EntityScores.get('people')).toBeGreaterThan(0);
            expect(second).toBe(first);
        });

        it('strictly isolates User A cache from User B (zero cross-user leakage)', async () => {
            const service = new UserEntityAffinityService();
            const provider = makeProvider();
            mockRunViewsFn.mockImplementation(async (_params: unknown, user: UserInfo) => {
                if (user.ID === userA.ID) {
                    return [
                        { Success: true, Results: [{ Entity: 'People', TotalCount: 20, LatestAt: new Date() }] },
                        { Success: true, Results: [{ Entity: 'People', __mj_CreatedAt: new Date() }] },
                    ];
                }
                return [
                    { Success: true, Results: [{ Entity: 'Companies', TotalCount: 20, LatestAt: new Date() }] },
                    { Success: true, Results: [] },
                ];
            });

            const profileA = await service.GetProfileForUser(userA, provider);
            const profileB = await service.GetProfileForUser(userB, provider);

            expect(mockRunViewsFn).toHaveBeenCalledTimes(2);
            expect(profileA.EntityScores.get('people')).toBeGreaterThan(0.5);
            expect(profileA.EntityScores.get('companies')).toBeUndefined();
            expect(profileB.EntityScores.get('companies')).toBeGreaterThan(0.5);
            expect(profileB.EntityScores.get('people')).toBeUndefined();
        });

        it('isolates caches across distinct IMetadataProvider instances', async () => {
            const service = new UserEntityAffinityService();
            const provider1 = makeProvider();
            const provider2 = makeProvider();
            mockRunViewsFn
                .mockResolvedValueOnce([
                    { Success: true, Results: [{ Entity: 'People', TotalCount: 10, LatestAt: new Date() }] },
                    { Success: true, Results: [] },
                ])
                .mockResolvedValueOnce([
                    { Success: true, Results: [{ Entity: 'Projects', TotalCount: 10, LatestAt: new Date() }] },
                    { Success: true, Results: [] },
                ]);

            const p1 = await service.GetProfileForUser(userA, provider1);
            const p2 = await service.GetProfileForUser(userA, provider2);

            expect(p1.EntityScores.has('people')).toBe(true);
            expect(p1.EntityScores.has('projects')).toBe(false);
            expect(p2.EntityScores.has('projects')).toBe(true);
            expect(p2.EntityScores.has('people')).toBe(false);
        });

        it('coalesces concurrent in-flight loads for the same user into a single RunViews call', async () => {
            const service = new UserEntityAffinityService();
            const provider = makeProvider();
            let resolveQuery!: (val: unknown) => void;
            mockRunViewsFn.mockImplementation(
                () => new Promise(resolve => { resolveQuery = resolve; })
            );

            const p1 = service.GetProfileForUser(userA, provider);
            const p2 = service.GetProfileForUser(userA, provider);
            resolveQuery([
                { Success: true, Results: [{ Entity: 'People', TotalCount: 8, LatestAt: new Date() }] },
                { Success: true, Results: [] },
            ]);

            const [r1, r2] = await Promise.all([p1, p2]);
            expect(mockRunViewsFn).toHaveBeenCalledTimes(1);
            expect(r1).toBe(r2);
        });

        it('gracefully degrades to empty profile when no contextUser, missing entities, or RunViews throws', async () => {
            const service = new UserEntityAffinityService();
            const provider = makeProvider();

            // Missing user / empty user ID -> zero DB queries
            expect(await service.GetProfileForUser(undefined, provider)).toBe(EMPTY_AFFINITY_PROFILE);
            expect(await service.GetProfileForUser({ ID: '  ' } as UserInfo, provider)).toBe(EMPTY_AFFINITY_PROFILE);
            expect(mockRunViewsFn).not.toHaveBeenCalled();

            // Entities absent from metadata -> zero DB queries
            expect(await service.GetProfileForUser(userA, makeProvider([]))).toBe(EMPTY_AFFINITY_PROFILE);
            expect(mockRunViewsFn).not.toHaveBeenCalled();

            // RunViews throws -> empty profile, never throws, negative-cached briefly to avoid hammering a failing DB
            service.FailureCacheTTLMs = 60_000;
            mockRunViewsFn.mockRejectedValueOnce(new Error('DB temporarily unavailable'));
            expect(await service.GetProfileForUser(userA, provider)).toBe(EMPTY_AFFINITY_PROFILE);

            // Within failure cooldown, does NOT re-issue a failing RunViews
            expect(await service.GetProfileForUser(userA, provider)).toBe(EMPTY_AFFINITY_PROFILE);
            expect(mockRunViewsFn).toHaveBeenCalledTimes(1);

            // Once invalidated (or after cooldown expires), recovers cleanly
            service.InvalidateForUser(userA.ID, provider);
            mockRunViewsFn.mockResolvedValueOnce([
                { Success: true, Results: [{ Entity: 'People', TotalCount: 10, LatestAt: new Date() }] },
                { Success: true, Results: [] },
            ]);
            const recovered = await service.GetProfileForUser(userA, provider);
            expect(recovered.EntityScores.get('people')).toBeGreaterThan(0);
        });

        it('negative-caches timeouts briefly and adopts late-arriving DB results (Opus Finding #4)', async () => {
            const service = new UserEntityAffinityService();
            service.LoadTimeoutMs = 15;
            service.FailureCacheTTLMs = 60_000;
            const provider = makeProvider();

            let resolveSlow!: (val: unknown) => void;
            mockRunViewsFn.mockImplementationOnce(
                () => new Promise(resolve => { resolveSlow = resolve; })
            );

            // First call hits timeout and degrades cleanly to empty
            const timedOut = await service.GetProfileForUser(userA, provider);
            expect(timedOut).toBe(EMPTY_AFFINITY_PROFILE);

            // Second call immediately after hits negative cache (does NOT fire another slow RunViews!)
            const cooledDown = await service.GetProfileForUser(userA, provider);
            expect(cooledDown).toBe(EMPTY_AFFINITY_PROFILE);
            expect(mockRunViewsFn).toHaveBeenCalledTimes(1);

            // When the slow DB query finishes later, it warms the cache for subsequent searches
            resolveSlow([
                { Success: true, Results: [{ Entity: 'People', TotalCount: 15, LatestAt: new Date() }] },
                { Success: true, Results: [] },
            ]);
            await new Promise(resolve => setTimeout(resolve, 10));

            const warmed = await service.GetProfileForUser(userA, provider);
            expect(warmed.EntityScores.get('people')).toBeGreaterThan(0);
            expect(mockRunViewsFn).toHaveBeenCalledTimes(1);
        });

        it('fences in-flight loads against InvalidateForUser so stale data cannot repopulate cache (Opus Finding #7)', async () => {
            const service = new UserEntityAffinityService();
            const provider = makeProvider();
            let resolveStale!: (val: unknown) => void;
            mockRunViewsFn
                .mockImplementationOnce(() => new Promise(resolve => { resolveStale = resolve; }))
                .mockResolvedValueOnce([
                    { Success: true, Results: [{ Entity: 'Projects', TotalCount: 20, LatestAt: new Date() }] },
                    { Success: true, Results: [] },
                ]);

            const stalePromise = service.GetProfileForUser(userA, provider);
            // Invalidate while the first load is still in flight
            service.InvalidateForUser(userA.ID, provider);

            // Resolve the stale load AFTER invalidation
            resolveStale([
                { Success: true, Results: [{ Entity: 'OldEntity', TotalCount: 20, LatestAt: new Date() }] },
                { Success: true, Results: [] },
            ]);
            await stalePromise;

            // Next call must NOT get 'oldentity' from cache — it must fetch fresh data
            const fresh = await service.GetProfileForUser(userA, provider);
            expect(fresh.EntityScores.has('oldentity')).toBe(false);
            expect(fresh.EntityScores.has('projects')).toBe(true);
            expect(mockRunViewsFn).toHaveBeenCalledTimes(2);
        });

        it('invalidates only the target user when InvalidateForUser is called', async () => {
            const service = new UserEntityAffinityService();
            const provider = makeProvider();
            mockRunViewsFn.mockResolvedValue([
                { Success: true, Results: [{ Entity: 'People', TotalCount: 10, LatestAt: new Date() }] },
                { Success: true, Results: [] },
            ]);

            await service.GetProfileForUser(userA, provider);
            await service.GetProfileForUser(userB, provider);
            expect(mockRunViewsFn).toHaveBeenCalledTimes(2);

            service.InvalidateForUser(userA.ID, provider);
            await service.GetProfileForUser(userB, provider); // still cached
            expect(mockRunViewsFn).toHaveBeenCalledTimes(2);

            await service.GetProfileForUser(userA, provider); // reloaded
            expect(mockRunViewsFn).toHaveBeenCalledTimes(3);
        });
    });
});
