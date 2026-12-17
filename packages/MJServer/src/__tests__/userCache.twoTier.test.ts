/**
 * MJ-126 on `next`: `UserCache` behind the storage MJAPI really hands it when Redis is configured —
 * {@link WrapSharedCacheWithL1}'s two-tier wrapper — with the events wired as {@link WireSharedCacheEvents}
 * wires them. Only the Redis transport is replaced: two {@link BusRedisStorage} instances share one
 * key/value map and one in-memory message bus, as two MJAPI processes share one Redis. The wrapper's
 * pass-through, the event routing (`RouteSharedCacheEvent` → `LocalCacheManager.DispatchCacheChange`)
 * and `UserCache` are the production code.
 *
 * `UserCache` is a process singleton, so "this process" is the instance whose wrapper `UserCache` holds,
 * and the peer is the other instance, driven by the test as another server's cache would drive it.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BaseEntity, type CacheChangedEvent, type ILocalStorageProvider, type UserInfo } from '@memberjunction/core';
import { MJEventType, MJGlobal } from '@memberjunction/global';
import { USER_CACHE_CHANGED_CHANNEL, UserCache, type UsersChangedMessage } from '@memberjunction/generic-database-provider';
import { RedisLocalStorageProvider, type ChannelMessageHandler } from '@memberjunction/redis-provider';
import { WireSharedCacheEvents, WrapSharedCacheWithL1 } from '../sharedCache.js';

const STAMP_KEY = '__MJ_UserCache_Stamp__';
const PEER_PROCESS = 'peer-process-0000-4000-8000-000000000000';
const ADA = '11111111-1111-4111-8111-111111111111';
const GRACE = '22222222-2222-4222-8222-222222222222';
const LINUS = '33333333-3333-4333-8333-333333333333';
/** Rows are written a minute apart, so the staleness lookback (15 s) reaches only the newest row. */
const TICK_MS = 60_000;

/** What two processes share through Redis: keys, channel subscribers, and keyspace listeners. */
class SharedRedis {
    Store = new Map<string, string>();
    Subscribers = new Map<string, Set<ChannelMessageHandler>>();
    Listeners = new Map<BusRedisStorage, Array<(event: CacheChangedEvent) => void>>();
    Published: Array<{ Channel: string; Payload: string }> = [];
    SubscribeCalls = 0;
    /** Redis unreachable: PUBLISH answers 0 without throwing. */
    PublishReturnsZero = false;
    /** SUBSCRIBE fails this many more times. */
    FailSubscribes = 0;
    /** PUBLISH never settles, as a command queued on a dead connection. */
    PublishNeverSettles = false;
}

/**
 * A Redis provider that never connects (`lazyConnect`, no offline queue). Keys, channels and change
 * events go through {@link SharedRedis}: a `SetItem` or `Remove` reaches every OTHER instance's
 * `OnCacheChanged` callbacks, as Redis keyspace messages reach a peer.
 */
class BusRedisStorage extends RedisLocalStorageProvider {
    public constructor(private readonly bus: SharedRedis, public readonly ServerId: string) {
        super({ enableLogging: false, enablePubSub: true, options: { lazyConnect: true, enableOfflineQueue: false } });
        bus.Listeners.set(this, []);
    }

    private slot(key: string, category?: string): string {
        return `${category || 'default'}|${key}`;
    }
    private announce(key: string, category: string | undefined, action: 'set' | 'removed'): void {
        const event: CacheChangedEvent = { CacheKey: key, Category: category || 'default', Action: action, Timestamp: Date.now(), SourceServerId: this.ServerId };
        for (const [instance, callbacks] of this.bus.Listeners) {
            if (instance !== this) {
                for (const cb of callbacks) cb(event);
            }
        }
    }

    override async GetItem<T = unknown>(key: string, category?: string): Promise<T | null> {
        const raw = this.bus.Store.get(this.slot(key, category));
        return raw === undefined ? null : (JSON.parse(raw) as T);
    }
    override async SetItem<T>(key: string, value: T, category?: string): Promise<void> {
        this.bus.Store.set(this.slot(key, category), JSON.stringify(value));
        this.announce(key, category, 'set');
    }
    override async Remove(key: string, category?: string): Promise<void> {
        this.bus.Store.delete(this.slot(key, category));
        this.announce(key, category, 'removed');
    }
    override async StartListening(): Promise<void> {
        /* the bus delivers; the real one opens an ioredis subscriber, which cannot connect here */
    }
    override OnCacheChanged(callback: (event: CacheChangedEvent) => void): () => void {
        const callbacks = this.bus.Listeners.get(this) ?? [];
        callbacks.push(callback);
        this.bus.Listeners.set(this, callbacks);
        return () => { callbacks.splice(callbacks.indexOf(callback), 1); };
    }
    override async PublishMessageAndWait(channel: string, payload: string): Promise<number> {
        if (this.bus.PublishNeverSettles) return new Promise<number>(() => undefined);
        if (this.bus.PublishReturnsZero) return 0;
        this.bus.Published.push({ Channel: channel, Payload: payload });
        const handlers = [...(this.bus.Subscribers.get(channel) ?? [])];
        for (const handler of handlers) void handler(payload);
        return handlers.length;
    }
    override async SubscribeToChannel(channel: string, handler: ChannelMessageHandler): Promise<() => void> {
        this.bus.SubscribeCalls += 1;
        if (this.bus.FailSubscribes > 0) {
            this.bus.FailSubscribes -= 1;
            throw new Error(`Redis is unreachable; cannot subscribe to "${channel}" until it reconnects`);
        }
        const handlers = this.bus.Subscribers.get(channel) ?? new Set<ChannelMessageHandler>();
        handlers.add(handler);
        this.bus.Subscribers.set(channel, handlers);
        return () => { handlers.delete(handler); };
    }
}

interface UserRow { ID: string; Email: string; Name: string; Type: string; IsActive: boolean; __mj_UpdatedAt: Date }
type Row = Record<string, string | number | boolean | Date | null>;

/** `vwUsers` and `vwUserRoles` (no roles), and every statement run against them. */
class FakeUserDatabase {
    Users = new Map<string, UserRow>();
    Statements: string[] = [];
    private clock = Date.UTC(2026, 11, 1);

    PutUser(id: string, email: string, isActive = true): void {
        this.clock += TICK_MS;
        this.Users.set(id, { ID: id, Email: email, Name: email, Type: 'User', IsActive: isActive, __mj_UpdatedAt: new Date(this.clock) });
    }
    get FullUserReads(): number { return this.Statements.filter((s) => /^SELECT \* FROM .*vwUsers\]?$/.test(s)).length; }
    get PerUserReads(): string[] { return this.Statements.filter((s) => /^SELECT \* FROM .*vwUsers\]? WHERE /.test(s)); }
    get DeltaReads(): string[] { return this.Statements.filter((s) => s.includes('>=')); }

    Execute(sql: string): Row[] {
        this.Statements.push(sql);
        const users = [...this.Users.values()];
        if (sql.includes('>=')) {
            const since = new Date(/'(\d{4}-[^']*)'/.exec(sql)?.[1] ?? '');
            return users.filter((u) => u.__mj_UpdatedAt >= since).map((u) => ({ Scope: 'users', ID: u.ID }));
        }
        if (sql.includes('UNION ALL')) {
            const newest = users.reduce<Date | null>((m, u) => (m === null || u.__mj_UpdatedAt > m ? u.__mj_UpdatedAt : m), null);
            return [
                { Scope: 'users', RowCount: users.length, MaxUpdatedAt: newest },
                { Scope: 'roles', RowCount: 0, MaxUpdatedAt: null },
            ];
        }
        if (sql.includes('vwUserRoles')) return [];
        if (!sql.includes(' WHERE ')) return users.map((u) => ({ ...u }));
        const quoted = [...sql.matchAll(/'([^']*)'/g)].map((m) => m[1].toLowerCase());
        return users.filter((u) => quoted.includes(u.ID.toLowerCase())).map((u) => ({ ...u }));
    }
}

type RefreshProvider = Parameters<UserCache['Refresh']>[0];

function fakeProvider(db: FakeUserDatabase, storage: ILocalStorageProvider): RefreshProvider {
    const provider = {
        MJCoreSchemaName: '__mj',
        Entities: [],
        TransactionDepth: 0,
        LocalStorageProvider: storage,
        EntityByName: (): undefined => undefined,
        QuoteIdentifier: (name: string): string => `[${name}]`,
        QuoteSchemaAndView: (schema: string, view: string): string => `[${schema}].[${view}]`,
        ExecuteSQL: async (sql: string): Promise<Row[]> => db.Execute(sql),
    };
    return provider as unknown as RefreshProvider; // test double: the members UserCache reads (LoadUsers, viewFor, readDatabaseStamp, readChangedSince)
}

/** Raises the event `BaseEntity.RaiseEvent` raises when this process saves a user. */
function raiseUserSave(id: string, email: string): void {
    const baseEntity = { EntityInfo: { Name: 'MJ: Users' }, GetAll: (): Row => ({ ID: id, Email: email }) };
    MJGlobal.Instance.RaiseEvent({
        component: baseEntity as unknown as BaseEntity, // test double: the members UserCache's event handler reads
        event: MJEventType.ComponentEvent,
        eventCode: BaseEntity.BaseEventCode,
        args: { type: 'save', baseEntity, payload: null, saveSubType: 'update', ChangedFieldNames: ['Email'] },
    });
}

async function until(done: () => boolean, label: string): Promise<void> {
    for (let i = 0; i < 400; i++) {
        if (done()) return;
        await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error(`timed out waiting for: ${label}`);
}
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 60));

const cache = UserCache.Instance;
const original = {
    ChangeDebounceMs: UserCache.ChangeDebounceMs,
    PeerNoticeJitterMs: UserCache.PeerNoticeJitterMs,
    AlsoWriteStamp: UserCache.AlsoWriteStamp,
    UsersChangedPublishTimeoutMs: UserCache.UsersChangedPublishTimeoutMs,
};
let originalUsers: UserInfo[] = [];
let bus: SharedRedis;
let db: FakeUserDatabase;
let thisRedis: BusRedisStorage;
let peerRedis: BusRedisStorage;
let thisWrapper: ILocalStorageProvider;
let peerWrapper: ILocalStorageProvider;

/** As MJAPI starts: wrap the Redis provider, wire its events, and hand the wrapper to the cache. */
async function startThisProcess(): Promise<void> {
    thisWrapper = WrapSharedCacheWithL1(thisRedis);
    await WireSharedCacheEvents(thisRedis, () => undefined);
    await cache.Refresh(fakeProvider(db, thisWrapper));
}

const stampWrites = (): boolean => bus.Store.has(`default|${STAMP_KEY}`);
const published = (): UsersChangedMessage[] =>
    bus.Published.filter((p) => p.Channel === USER_CACHE_CHANGED_CHANNEL).map((p) => JSON.parse(p.Payload) as UsersChangedMessage);

beforeEach(async () => {
    UserCache.ChangeDebounceMs = 5;
    UserCache.PeerNoticeJitterMs = 0;
    UserCache.AlsoWriteStamp = false; // every server runs this release; the legacy stamp is covered elsewhere
    UserCache.UsersChangedPublishTimeoutMs = original.UsersChangedPublishTimeoutMs;
    originalUsers = cache.Users;
    bus = new SharedRedis();
    db = new FakeUserDatabase();
    db.PutUser(ADA, 'ada@example.org');
    db.PutUser(GRACE, 'grace@example.org');
    db.PutUser(LINUS, 'linus@example.org');
    thisRedis = new BusRedisStorage(bus, 'this-server');
    peerRedis = new BusRedisStorage(bus, 'peer-server');
    peerWrapper = WrapSharedCacheWithL1(peerRedis);
});
afterEach(async () => {
    vi.useRealTimers();
    await settle();
    cache.Dispose();
    cache.SetUsers(originalUsers);
});
afterAll(() => {
    UserCache.ChangeDebounceMs = original.ChangeDebounceMs;
    UserCache.PeerNoticeJitterMs = original.PeerNoticeJitterMs;
    UserCache.AlsoWriteStamp = original.AlsoWriteStamp;
    UserCache.UsersChangedPublishTimeoutMs = original.UsersChangedPublishTimeoutMs;
});

describe('UserCache through the two-tier wrapper (MJ-126)', () => {
    it('hands UserCache the two-tier wrapper, not the Redis provider', async () => {
        await startThisProcess();
        expect(thisWrapper).not.toBe(thisRedis);
        expect(thisWrapper.constructor.name).toBe('TwoTierCacheStorageProvider');
    });

    it("a peer's per-user message reaches UserCache through the wrapper and reloads only that user", async () => {
        await startThisProcess();
        await until(() => (bus.Subscribers.get(USER_CACHE_CHANGED_CHANNEL)?.size ?? 0) === 1, 'subscription through the wrapper');
        db.PutUser(GRACE, 'grace@example.org', false);
        db.Statements = [];

        const message: UsersChangedMessage = { Source: PEER_PROCESS, UserIDs: [GRACE] };
        expect(await peerWrapper.PublishMessageAndWait?.(USER_CACHE_CHANGED_CHANNEL, JSON.stringify(message))).toBe(1);

        await until(() => cache.UserByID(GRACE)?.IsActive === false, 'Grace reloaded');
        expect(db.PerUserReads).toHaveLength(1);
        expect(db.PerUserReads[0]).toContain(GRACE);
        expect(db.FullUserReads).toBe(0);
        expect(published()).toHaveLength(1); // the peer's own; this process does not re-announce it
    });

    it("a peer's stamp notice reaches UserCache and triggers its staleness check", async () => {
        await startThisProcess();
        db.PutUser(LINUS, 'linus@example.org', false);
        db.Statements = [];

        await peerWrapper.SetItem(STAMP_KEY, new Date().toISOString(), 'default');

        await until(() => cache.UserByID(LINUS)?.IsActive === false, 'Linus reloaded by the delta check');
        expect(db.DeltaReads).toHaveLength(1);
        expect(db.PerUserReads).toHaveLength(1);
        expect(db.FullUserReads).toBe(0);
    });

    it('a local change publishes one message on mj-user-cache-users-changed through the wrapper', async () => {
        await startThisProcess();
        await peerWrapper.SubscribeToChannel?.(USER_CACHE_CHANGED_CHANNEL, () => undefined); // the peer's UserCache
        await until(() => (bus.Subscribers.get(USER_CACHE_CHANGED_CHANNEL)?.size ?? 0) === 2, 'both subscribed');
        db.PutUser(ADA, 'ada.renamed@example.org');

        raiseUserSave(ADA, 'ada.renamed@example.org');

        await until(() => published().length === 1, 'one message');
        await settle();
        expect(published()).toEqual([{ Source: MJGlobal.Instance.ProcessUUID, UserIDs: [ADA.toLowerCase()] }]);
        expect(cache.UserByID(ADA)?.Email).toBe('ada.renamed@example.org');
        expect(stampWrites()).toBe(false); // the peer received it, and AlsoWriteStamp is off
    });

    it("when a publish returns 0, UserCache writes the stamp through the wrapper's SetItem", async () => {
        await startThisProcess();
        await until(() => (bus.Subscribers.get(USER_CACHE_CHANGED_CHANNEL)?.size ?? 0) === 1, 'subscribed');
        const setItem = vi.spyOn(thisWrapper, 'SetItem');
        const peerHeard: CacheChangedEvent[] = [];
        peerRedis.OnCacheChanged((event) => peerHeard.push(event));
        bus.PublishReturnsZero = true;
        db.PutUser(ADA, 'ada.renamed@example.org');

        raiseUserSave(ADA, 'ada.renamed@example.org');

        await until(stampWrites, 'stamp written');
        expect(setItem).toHaveBeenCalledWith(STAMP_KEY, expect.any(String), 'default');
        expect(peerHeard.map((e) => e.CacheKey)).toContain(STAMP_KEY);
    });

    it('a subscribe that throws is retried on the next staleness tick', async () => {
        bus.FailSubscribes = 1;
        await startThisProcess();
        await until(() => bus.SubscribeCalls === 1, 'first subscribe attempt');
        await settle();
        expect(bus.Subscribers.get(USER_CACHE_CHANGED_CHANNEL)?.size ?? 0).toBe(0);

        await cache.RefreshIfChangedInDatabase(); // the staleness tick

        await until(() => (bus.Subscribers.get(USER_CACHE_CHANGED_CHANNEL)?.size ?? 0) === 1, 'subscribed on retry');
        expect(bus.SubscribeCalls).toBe(2);
    });

    it('a publish that never settles is abandoned after UsersChangedPublishTimeoutMs and the stamp is written', async () => {
        await startThisProcess();
        await until(() => (bus.Subscribers.get(USER_CACHE_CHANGED_CHANNEL)?.size ?? 0) === 1, 'subscribed');
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        bus.PublishNeverSettles = true;
        db.PutUser(ADA, 'ada.renamed@example.org');

        raiseUserSave(ADA, 'ada.renamed@example.org');
        await vi.advanceTimersByTimeAsync(UserCache.ChangeDebounceMs);
        await vi.advanceTimersByTimeAsync(UserCache.UsersChangedPublishTimeoutMs - 1);
        expect(stampWrites()).toBe(false);

        await vi.advanceTimersByTimeAsync(1);
        expect(stampWrites()).toBe(true);
        expect(cache.UserByID(ADA)?.Email).toBe('ada.renamed@example.org');
    });
});
