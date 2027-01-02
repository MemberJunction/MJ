import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Tests for SearchKnowledgeStreamResolver's wire mapping: a `provider` event is progress only.
 *
 * A provider's hits arrive before the engine's permission pass — rows the caller's row filters would drop,
 * external-index hits not yet verified against the entity they name, content whose origin the caller may not
 * read. The engine no longer puts them on its `provider` events, and the resolver does not forward them either,
 * whatever the event holds: the client gets ProviderName, DurationMs and ResultCount, and results only in
 * `fused`/`final`.
 */

const { streamEvents, streamCalls, resolveEffectivePermission, logForbiddenSearch } = vi.hoisted(() => ({
    streamEvents: { current: [] as unknown[] },
    streamCalls: { count: 0 },
    resolveEffectivePermission: vi.fn(),
    logForbiddenSearch: vi.fn(),
}));

vi.mock('@memberjunction/search-engine', () => ({
    SearchEngine: {
        Instance: {
            streamSearch: async function* () {
                streamCalls.count++;
                for (const ev of streamEvents.current) yield ev;
            },
            LogForbiddenSearch: logForbiddenSearch,
        },
    },
    GetSearchScopePermissionResolver: () => ({ ResolveEffectivePermission: resolveEffectivePermission }),
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return { ...actual, LogError: vi.fn(), LogStatus: vi.fn() };
});

// Mock type-graphql to avoid the reflect-metadata dependency (the SearchKnowledgeResolver tests do the same).
vi.mock('type-graphql', () => {
    const noop = () => () => undefined;
    const passthrough = () => (target: unknown) => target;
    return {
        Resolver: passthrough, Mutation: noop, Query: noop, Subscription: noop, Arg: noop, Args: noop, Ctx: noop,
        ObjectType: passthrough, InputType: passthrough, ArgsType: passthrough, Field: noop,
        Float: Number, Int: Number, ID: String, Authorized: noop, PubSub: noop, Root: noop,
    };
});

import type { PubSubEngine } from 'type-graphql';
import type { UserInfo } from '@memberjunction/core';
import {
    SearchKnowledgeStreamResolver,
    SearchStreamEventsFilter,
    SearchStreamNotification,
    type SearchStreamTopicPayload,
} from '../resolvers/SearchKnowledgeStreamResolver.js';
import type { AppContext, UserPayload } from '../types.js';

class TestStreamResolver extends SearchKnowledgeStreamResolver {
    protected override GetUserFromPayload(_userPayload: UserPayload): UserInfo | undefined {
        return { ID: 'test-user-id', Email: 'test@test.com', Name: 'Test User' } as UserInfo;
    }
}

const hit = (recordID: string) => ({
    ID: `r-${recordID}`, EntityName: 'Customers', RecordID: recordID, SourceType: 'fulltext', ResultType: 'entity-record',
    Title: `title of ${recordID}`, Snippet: `snippet of ${recordID}`, Score: 0.5, ScoreBreakdown: {}, Tags: [],
    MatchedAt: new Date(), RawMetadata: `{"secret":"${recordID}"}`, ProviderId: 'prov-azure',
});

/** Run a stream to completion and return what the resolver published, in order. */
async function publishedFor(events: unknown[]): Promise<SearchStreamNotification[]> {
    streamEvents.current = events;
    const published: SearchStreamNotification[] = [];
    const pubSub = { publish: vi.fn(async (_topic: string, payload: SearchStreamNotification) => { published.push(payload); }) };
    const start = await new TestStreamResolver().StreamScopedSearch(
        'budget', 20, undefined, undefined, undefined, undefined,
        pubSub as unknown as PubSubEngine, { userPayload: {} } as never,
    );
    expect(start.Success).toBe(true);
    await vi.waitFor(() => expect(published.some(p => p.Phase === 'final' || p.Phase === 'error')).toBe(true),
        { timeout: 500, interval: 5 });
    return published;
}

describe('SearchKnowledgeStreamResolver — provider events are progress only', () => {
    beforeEach(() => { vi.clearAllMocks(); });

    it('publishes the count and no result, even when a provider event carries hits', async () => {
        // An engine that (wrongly) put hits on a provider event: the resolver still must not forward them.
        const published = await publishedFor([
            { phase: 'provider', providerName: 'FullText', results: [hit('row-filtered')], resultCount: 1, durationMs: 7 },
            { phase: 'fused', results: [] },
            { phase: 'final', results: [], sourceCounts: { Vector: 0, FullText: 1, Entity: 0, Storage: 0 }, elapsedMs: 9 },
        ]);

        const progress = published.find(p => p.Phase === 'provider');
        expect(progress).toMatchObject({ Phase: 'provider', ProviderName: 'FullText', DurationMs: 7, ResultCount: 1, Results: [] });
        expect(JSON.stringify(progress)).not.toContain('row-filtered');
    });

    it('carries results on final, mapped as the synchronous resolver maps them', async () => {
        const published = await publishedFor([
            { phase: 'provider', providerName: 'FullText', results: [], resultCount: 1, durationMs: 7 },
            { phase: 'fused', results: [hit('readable')] },
            { phase: 'final', results: [hit('readable')], sourceCounts: { Vector: 0, FullText: 1, Entity: 0, Storage: 0 }, elapsedMs: 9 },
        ]);

        const final = published.find(p => p.Phase === 'final');
        expect(final?.Results?.map(r => r.RecordID)).toEqual(['readable']);
        expect(final?.ResultCount).toBeUndefined();
    });
});

describe('SearchKnowledgeStreamResolver — the scope permission gate runs before the stream starts', () => {
    const verdict = (Allowed: boolean, Level: string) => ({ Allowed, Level, Source: 'NoGrant', Reason: 'judged in test' });

    beforeEach(() => {
        streamEvents.current = [{ phase: 'final', results: [], sourceCounts: { Vector: 0, FullText: 0, Entity: 0, Storage: 0 }, elapsedMs: 1 }];
        streamCalls.count = 0;
        resolveEffectivePermission.mockReset();
        logForbiddenSearch.mockReset();
    });

    async function start(scopeIDs: string[]) {
        const pubSub = { publish: vi.fn(async () => undefined) };
        const result = await new TestStreamResolver().StreamScopedSearch(
            'budget', 20, undefined, scopeIDs, undefined, undefined,
            pubSub as unknown as PubSubEngine, { userPayload: {} } as never,
        );
        return { result, pubSub };
    }

    it('refuses a denied scope, logs it, and never starts the stream or publishes', async () => {
        resolveEffectivePermission.mockResolvedValue(verdict(false, 'None'));

        const { result, pubSub } = await start(['scope-a']);

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toMatch(/^Forbidden: refused for this user on scope 'scope-a'/);
        expect(logForbiddenSearch).toHaveBeenCalledTimes(1);
        await new Promise((r) => setTimeout(r, 20));
        expect(streamCalls.count).toBe(0);
        expect(pubSub.publish).not.toHaveBeenCalled();
    });

    it('refuses a Read-level grant: Read is metadata only, not search', async () => {
        resolveEffectivePermission.mockResolvedValue(verdict(true, 'Read'));

        const { result } = await start(['scope-a']);

        expect(result.Success).toBe(false);
        await new Promise((r) => setTimeout(r, 20));
        expect(streamCalls.count).toBe(0);
    });

    it('judges every requested scope and starts the stream when all may be searched', async () => {
        resolveEffectivePermission.mockResolvedValue(verdict(true, 'Search'));

        const { result } = await start(['scope-a', 'scope-b']);

        expect(result.Success).toBe(true);
        expect(resolveEffectivePermission).toHaveBeenCalledTimes(2);
        await vi.waitFor(() => expect(streamCalls.count).toBe(1), { timeout: 500, interval: 5 });
    });
});

describe('SearchKnowledgeStreamResolver — F-12 owner-scoped SearchStreamEvents subscription', () => {
    const STREAM_ID = '11111111-1111-4111-8111-111111111111';
    const OTHER_STREAM_ID = '22222222-2222-4222-8222-222222222222';
    const ALICE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const BOB_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const SHARED_ANON_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

    const ctxFor = (user: UserInfo | undefined): AppContext => ({
        userPayload: user ? { email: user.Email, userRecord: user } : undefined,
    } as unknown as AppContext);

    it('stamps OwnerKey onto published stream envelopes and strips OwnerKey on GraphQL delivery', async () => {
        const published = (await publishedFor([
            { phase: 'final', results: [], sourceCounts: { Vector: 0, FullText: 0, Entity: 0, Storage: 0 }, elapsedMs: 2 },
        ])) as SearchStreamTopicPayload[];

        expect(published[0].OwnerKey).toBe('test-user-id');

        const projected = new SearchKnowledgeStreamResolver().SearchStreamEvents(published[0], published[0].StreamID);
        expect('OwnerKey' in projected).toBe(false);
        expect(projected.StreamID).toBe(published[0].StreamID);
    });

    it('SearchStreamEventsFilter enforces BOTH StreamID and owner principal key (fail-closed)', () => {
        const alice = { ID: ALICE_ID, Email: 'alice@example.com' } as UserInfo;
        const bob = { ID: BOB_ID, Email: 'bob@example.com' } as UserInfo;
        const payload: SearchStreamTopicPayload = {
            StreamID: STREAM_ID,
            Phase: 'final',
            OwnerKey: ALICE_ID,
        };

        expect(SearchStreamEventsFilter({ payload, args: { streamID: STREAM_ID }, context: ctxFor(alice) })).toBe(true);
        // Bob cannot subscribe to Alice's stream even with the exact StreamID UUID
        expect(SearchStreamEventsFilter({ payload, args: { streamID: STREAM_ID }, context: ctxFor(bob) })).toBe(false);
        // Wrong streamID does not match even for Alice
        expect(SearchStreamEventsFilter({ payload, args: { streamID: OTHER_STREAM_ID }, context: ctxFor(alice) })).toBe(false);
        // Missing OwnerKey or missing subscriber fails closed
        expect(SearchStreamEventsFilter({ payload: { ...payload, OwnerKey: '' }, args: { streamID: STREAM_ID }, context: ctxFor(alice) })).toBe(false);
        expect(SearchStreamEventsFilter({ payload, args: { streamID: STREAM_ID }, context: ctxFor(undefined) })).toBe(false);
    });

    it('isolates two anonymous magic-link guests sharing SHARED_ANONYMOUS_USER_ID by per-session scope identity', () => {
        const guestA = {
            ID: SHARED_ANON_ID,
            Email: 'guest@magic-link.local',
            IsMagicLinkAnonymous: true,
            MagicLinkScope: { ResourceID: 'res-A' },
        } as unknown as UserInfo;
        const guestB = {
            ID: SHARED_ANON_ID,
            Email: 'guest@magic-link.local',
            IsMagicLinkAnonymous: true,
            MagicLinkScope: { ResourceID: 'res-B' },
        } as unknown as UserInfo;

        const payload: SearchStreamTopicPayload = {
            StreamID: STREAM_ID,
            Phase: 'final',
            OwnerKey: `${SHARED_ANON_ID.toLowerCase()}|res-A`,
        };

        expect(SearchStreamEventsFilter({ payload, args: { streamID: STREAM_ID }, context: ctxFor(guestA) })).toBe(true);
        expect(SearchStreamEventsFilter({ payload, args: { streamID: STREAM_ID }, context: ctxFor(guestB) })).toBe(false);
    });
});
