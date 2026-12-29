/**
 * Integration test: index groups, TTL and category clearing against a real Redis.
 *
 * The unit suite mocks ioredis, so it cannot prove what the Lua script does to a set's expiry or
 * what SCAN matches. These checks run the real commands. Every key is written under a per-run
 * prefix and removed afterwards.
 *
 * Requires a real Redis connection — set REDIS_URL to run. Skipped automatically otherwise.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import Redis from 'ioredis';
import type { CacheChangedEvent, CachedRunViewData, CacheRowDeltaPayload } from '@memberjunction/core';
import { RedisLocalStorageProvider } from '../RedisLocalStorageProvider.js';
import { TwoTierCacheStorageProvider } from '../TwoTierCacheStorageProvider.js';
import { ClearSharedCacheCategories } from '../SharedCacheClear.js';

const REDIS_URL = process.env.REDIS_URL;
const describeRedis = describe.skipIf(!REDIS_URL);
const CAT = 'RunViewCache';

describeRedis('Integration: index groups and TTL', () => {
    const prefix = `it-groups-${Date.now().toString(36)}`;
    let provider: RedisLocalStorageProvider;
    let raw: Redis;
    const groupKey = (group: string) => `${prefix}:__group__:${CAT}:${group}`;

    beforeAll(() => {
        provider = new RedisLocalStorageProvider({ url: REDIS_URL, keyPrefix: prefix, enableLogging: false });
        raw = new Redis(REDIS_URL!);
    });

    afterAll(async () => {
        const leftovers = await raw.keys(`${prefix}:*`);
        if (leftovers.length > 0) {
            await raw.del(...leftovers);
        }
        await provider.Disconnect();
        await raw.quit();
    });

    it('gives a group set the TTL of its first member', async () => {
        await provider.SetItem('G1|a', { v: 1 }, CAT, { IndexGroup: 'G1', TTLSeconds: 100 });
        const ttl = await raw.ttl(groupKey('G1'));
        expect(ttl).toBeGreaterThan(95);
        expect(ttl).toBeLessThanOrEqual(100);
        expect(await raw.ttl(`${prefix}:${CAT}:G1|a`)).toBeGreaterThan(95);
    });

    it('extends the set for a longer-lived member and never shortens it', async () => {
        await provider.SetItem('G2|long', 1, CAT, { IndexGroup: 'G2', TTLSeconds: 500 });
        await provider.SetItem('G2|short', 1, CAT, { IndexGroup: 'G2', TTLSeconds: 10 });
        expect(await raw.ttl(groupKey('G2'))).toBeGreaterThan(490);

        await provider.SetItem('G3|short', 1, CAT, { IndexGroup: 'G3', TTLSeconds: 10 });
        await provider.SetItem('G3|long', 1, CAT, { IndexGroup: 'G3', TTLSeconds: 500 });
        expect(await raw.ttl(groupKey('G3'))).toBeGreaterThan(490);
    });

    it('keeps a set persistent once it holds a member without expiry', async () => {
        await provider.SetItem('G4|ttl', 1, CAT, { IndexGroup: 'G4', TTLSeconds: 50 });
        await provider.SetItem('G4|forever', 1, CAT, { IndexGroup: 'G4', TTLSeconds: 0 });
        expect(await raw.ttl(groupKey('G4'))).toBe(-1);

        await provider.SetItem('G4|ttl2', 1, CAT, { IndexGroup: 'G4', TTLSeconds: 50 });
        expect(await raw.ttl(groupKey('G4'))).toBe(-1);
    });

    it('re-arms the expiry when the only member is rewritten with a TTL', async () => {
        await provider.SetItem('G5|a', 1, CAT, { IndexGroup: 'G5', TTLSeconds: 0 });
        expect(await raw.ttl(groupKey('G5'))).toBe(-1);
        await provider.SetItem('G5|a', 1, CAT, { IndexGroup: 'G5', TTLSeconds: 50 });
        expect(await raw.ttl(groupKey('G5'))).toBeGreaterThan(45);
    });

    it('prunes expired members when the group is read', async () => {
        await provider.SetItem('G6|stays', 1, CAT, { IndexGroup: 'G6', TTLSeconds: 100 });
        await provider.SetItem('G6|expires', 1, CAT, { IndexGroup: 'G6', TTLSeconds: 1 });
        await new Promise(resolve => setTimeout(resolve, 1500));

        expect(await provider.GetIndexGroupKeys(CAT, 'G6')).toEqual(['G6|stays']);
        expect(await raw.smembers(groupKey('G6'))).toEqual(['G6|stays']);
    });

    it('commits a multi-chunk hash with its expiry and rejects an incomplete result', async () => {
        const writer = new RedisLocalStorageProvider({
            url: REDIS_URL, keyPrefix: prefix, useHashForRunViewSlots: true, enableLogging: false,
        });
        const peer = new TwoTierCacheStorageProvider(writer);
        const key = 'chunked';
        const redisKey = `${prefix}:${CAT}:${key}`;
        const group = 'chunked-views';
        const slot = { results: Array.from({ length: 1001 }, (_, ID) => ({ ID })), maxUpdatedAt: '' };
        try {
            await writer.SetItem(key, slot, CAT, { IndexGroup: group, TTLSeconds: 60 });
            expect(await raw.hlen(redisKey)).toBe(slot.results.length + 1);
            expect(await raw.ttl(redisKey)).toBeGreaterThan(0);
            expect(await raw.smembers(groupKey(group))).toEqual([key]);
            expect(await writer.GetItem(key, CAT)).toEqual(slot);

            await raw.hdel(redisKey, 'r:1000');
            expect(await peer.GetItem(key, CAT)).toBeNull();
            expect((await peer.GetItems([key, 'absent'], CAT)).get(key)).toBeNull();
            expect(peer.L1EntryCount).toBe(0);

            // cjson encodes an empty Lua table as {} when deleting the only row.
            await writer.SetItem(key, { results: [{ ID: 1 }], maxUpdatedAt: '' }, CAT);
            const delta = {
                deletedPrimaryKeys: [{ ID: 1 }], upsertedRows: [], primaryKeyFields: ['ID'],
                maxUpdatedAt: '', rowCount: 0, totalRowCount: 0,
            };
            expect(await writer.ApplyRunViewRowDelta(key, JSON.stringify(delta), { results: [] })).toBe(true);
            expect(await peer.GetItem(key, CAT)).toMatchObject({ results: [] });
        } finally {
            await raw.del(redisKey, groupKey(group));
            await peer.Disconnect();
        }
    });

    it('rejects a delta collision before changing the old hash, then stores and publishes the full slot', async () => {
        const writer = new RedisLocalStorageProvider({
            url: REDIS_URL, keyPrefix: prefix, useHashForRunViewSlots: true, enablePubSub: true, enableLogging: false,
        });
        const tiered = new TwoTierCacheStorageProvider(writer);
        const key = 'delta-collision';
        const redisKey = `${prefix}:${CAT}:${key}`;
        const initial = { results: [{ ID: 'Abc' }], maxUpdatedAt: '' };
        const added = { ID: 'abc' };
        const updated = { ...initial, results: [...initial.results, added] };
        const delta = JSON.stringify({
            deletedPrimaryKeys: [], upsertedRows: [added], primaryKeyFields: ['ID'],
            maxUpdatedAt: '', rowCount: 2, totalRowCount: 2,
        });
        const options = {
            PrimaryKeyFields: ['ID'], TTLSeconds: 60, pubSubAction: 'row_delta' as const, pubSubData: delta,
        };
        try {
            const publish = vi.spyOn(writer.Client, 'publish');
            await writer.SetItem(key, initial, CAT);
            await vi.waitFor(() => expect(publish).toHaveBeenCalledTimes(1));
            publish.mockClear();

            expect.soft(await writer.ApplyRunViewRowDelta(key, delta, updated, options)).toBe(false);
            expect.soft(await writer.GetItem(key, CAT)).toEqual(initial);
            expect.soft(publish).not.toHaveBeenCalled();

            await tiered.ApplyRunViewRowDelta(key, delta, updated, options);
            expect.soft(await raw.type(redisKey)).toBe('string');
            expect.soft(await writer.GetItem(key, CAT)).toEqual(updated);
            expect(await raw.ttl(redisKey)).toBeGreaterThan(0);
            await vi.waitFor(() => expect(publish).toHaveBeenCalled());
            expect(publish).toHaveBeenCalledTimes(1);
            const event = JSON.parse(String(publish.mock.calls[0][1]));
            expect(event.Action).toBe('set');
            expect(JSON.parse(event.Data)).toEqual(updated);
        } finally {
            await raw.del(redisKey);
            await tiered.Disconnect();
        }
    });

    it.each([false, true])('applies a mixed delta in Redis order without a peer refill (composite=$0)', async composite => {
        const options = { url: REDIS_URL, keyPrefix: prefix, useHashForRunViewSlots: true, enableLogging: false, enablePubSub: true };
        const writer = new RedisLocalStorageProvider(options);
        const peer = new TwoTierCacheStorageProvider(new RedisLocalStorageProvider(options));
        const key = 'mixed-mutations';
        const primaryKeyFields = composite ? ['Org', 'Sequence'] : ['Sequence'];
        const rows = Array.from({ length: 100 }, (_, Sequence) => ({ Org: 'ABC', Sequence, Name: 'old' }));
        // Share a suffix and sequence with a removed row in a different organization.
        if (composite) rows.push({ Org: 'XYZ', Sequence: 2, Name: 'unrelated' });
        const updated = rows.slice(10, 50).map(row => ({ ...row, Org: 'abc', Name: 'changed' }));
        const append = [{ Org: 'ABC', Sequence: 102, Name: 'new' }, { ...rows[2], Name: 'back' }];
        const results = [...updated, ...rows.slice(50), ...append];
        const delta: CacheRowDeltaPayload = {
            primaryKeyFields, deletedPrimaryKeys: rows.slice(0, 10).map(row => ({ Org: 'abc', Sequence: row.Sequence })),
            upsertedRows: [...updated, ...append], maxUpdatedAt: 'after', rowCount: results.length, totalRowCount: results.length,
        };
        const write = { PrimaryKeyFields: primaryKeyFields, TTLSeconds: 60 };
        try {
            await writer.SetItem(key, { results: rows, maxUpdatedAt: 'before' }, CAT, write);
            await peer.RedisProvider.StartListening();
            const initial = await peer.GetItem<CachedRunViewData>(key, CAT);
            const refill = vi.spyOn(peer.RedisProvider, 'GetItem');
            // These two clients share a process ID. Change only the origin on the real message.
            vi.spyOn(writer.Client, 'publish').mockImplementation((channel, message) => {
                const event = JSON.parse(String(message)) as CacheChangedEvent;
                return raw.publish(channel, JSON.stringify({ ...event, SourceServerId: 'remote-writer' }));
            });
            expect(await writer.ApplyRunViewRowDelta(key, JSON.stringify(delta), { results }, write)).toBe(true);
            await vi.waitFor(async () => expect((await peer.GetItem<CachedRunViewData>(key, CAT))?.maxUpdatedAt).toBe('after'));
            const local = await peer.GetItem<CachedRunViewData>(key, CAT);
            const shared = await writer.GetItem<CachedRunViewData>(key, CAT);
            expect(refill).not.toHaveBeenCalled();
            expect(local?.results).toEqual(results);
            expect(local?.results).toEqual(shared?.results);
            expect(local?.results[40]).toBe(initial?.results[50]);
            expect(local?.totalRowCount).toBe(shared?.totalRowCount);
            expect(initial?.results).toEqual(rows);
        } finally {
            await Promise.all([peer.Disconnect(), writer.Disconnect()]);
        }
    });

    it('invalidates peers on shortened delta leases and persists hashes on a zero TTL', async () => {
        const options = { url: REDIS_URL, keyPrefix: prefix, useHashForRunViewSlots: true, enableLogging: false };
        const seed = new RedisLocalStorageProvider(options);
        const hash = new RedisLocalStorageProvider({ ...options, enablePubSub: true });
        const text = new RedisLocalStorageProvider({ ...options, enablePubSub: true, useHashForRunViewSlots: false });
        const peer = new TwoTierCacheStorageProvider(new RedisLocalStorageProvider({ ...options, enablePubSub: true }));
        const initial = { results: [{ ID: 1, Name: 'old' }], maxUpdatedAt: '' };
        const changed = { results: [{ ID: 1, Name: 'new' }], maxUpdatedAt: '' };
        const delta = JSON.stringify({
            deletedPrimaryKeys: [], upsertedRows: changed.results, primaryKeyFields: ['ID'],
            maxUpdatedAt: '', rowCount: 1, totalRowCount: 1,
        });
        const short = ['cold-text', 'cold-hash', 'shorter', 'was-persistent', 'full-hash', 'full-text'];
        const keys = [...short, 'persistent', 'ordinary', 'same-hash', 'same-text'];
        const received = new Map<string, CacheChangedEvent>();
        const unsubscribe = peer.OnCacheChanged(event => received.set(event.CacheKey, event));
        try {
            await peer.RedisProvider.StartListening();
            // Both clients share a process UUID here. Replace only the event origin
            // and send the actual writer payload over Redis to exercise the peer.
            for (const writer of [hash, text]) {
                vi.spyOn(writer.Client, 'publish').mockImplementation((channel, message) => {
                    const event = JSON.parse(String(message)) as CacheChangedEvent;
                    return raw.publish(channel, JSON.stringify({ ...event, SourceServerId: 'other-process' }));
                });
            }
            await Promise.all(keys.map(key => (key.endsWith('-text') ? provider : seed)
                .SetItem(key, initial, CAT, key === 'was-persistent' ? 0 : 60)));
            const before = await peer.GetItems(keys, CAT);
            for (const key of keys) expect(before.get(key)).toMatchObject(initial);
            // Losing the shared key does not evict an existing peer's local copy.
            await raw.del(`${prefix}:${CAT}:cold-text`, `${prefix}:${CAT}:cold-hash`);
            // An old string writer is compatible. The Lua script returns false
            // without emitting WRONGTYPE or touching the stored value.
            const evaluate = vi.spyOn(hash.Client, 'eval');
            expect(await hash.ApplyRunViewRowDelta('full-text', delta, changed)).toBe(false);
            await expect(evaluate.mock.results[0].value).resolves.toBe(0);
            const compact = { TTLSeconds: 1, pubSubAction: 'row_delta' as const, pubSubData: delta };
            await Promise.all([
                text.SetItem('cold-text', changed, CAT, compact),
                hash.SetItem('cold-hash', changed, CAT, compact),
                hash.SetItem('same-hash', changed, CAT, { ...compact, TTLSeconds: 60 }),
                text.SetItem('same-text', changed, CAT, { ...compact, TTLSeconds: 60 }),
                hash.SetItem('full-hash', changed, CAT, compact),
                text.SetItem('full-text', changed, CAT, compact),
                ...['shorter', 'was-persistent', 'persistent', 'ordinary'].map(async key => {
                    const TTLSeconds = key === 'persistent' ? 0 : key === 'ordinary' ? 60 : 1;
                    expect(await hash.ApplyRunViewRowDelta(key, delta, changed, { TTLSeconds })).toBe(true);
                }),
            ]);
            await vi.waitFor(() => expect(received.size).toBe(keys.length));
            expect.soft(await raw.pttl(`${prefix}:${CAT}:persistent`)).toBe(-1);
            for (const key of ['ordinary', 'same-text', 'same-hash']) {
                expect(received.get(key)).toMatchObject({ Action: 'row_delta', Data: delta });
                expect(peer.HasL1Key(key, CAT)).toBe(true);
                expect(await peer.GetItem(key, CAT)).toMatchObject(changed);
            }
            for (const key of short) {
                expect.soft(received.get(key)?.Action, key).toBe('set');
                expect.soft(peer.HasL1Key(key, CAT), key).toBe(false);
            }
            await new Promise(resolve => setTimeout(resolve, 1200));
            for (const key of short) {
                expect(await raw.pttl(`${prefix}:${CAT}:${key}`)).toBe(-2);
                expect.soft(await peer.GetItem(key, CAT), key).toBeNull();
            }
        } finally {
            unsubscribe();
            await raw.del(...keys.map(key => `${prefix}:${CAT}:${key}`));
            await Promise.all([seed.Disconnect(), hash.Disconnect(), text.Disconnect(), peer.Disconnect()]);
        }
    });

    it('expires peer queries and mixed hash/string views with Redis while retaining persistent slots', async () => {
        const options = { url: REDIS_URL, keyPrefix: prefix, useHashForRunViewSlots: true, enableLogging: false };
        const writer = new RedisLocalStorageProvider(options);
        const peer = new TwoTierCacheStorageProvider(new RedisLocalStorageProvider(options));
        const slot = { results: [{ ID: 'row' }], maxUpdatedAt: '' };
        try {
            await writer.SetItem('ttl-hash', slot, CAT, 1);
            await writer.SetItem('ttl-query', slot, 'RunQueryCache', 1);
            await provider.SetItem('ttl-string', slot, CAT, 0);
            expect(await peer.GetItem('ttl-query', 'RunQueryCache')).toEqual(slot);
            const views = await peer.GetItems(['ttl-hash', 'ttl-string'], CAT);
            expect(views.get('ttl-hash')).toEqual(slot);
            expect(views.get('ttl-string')).toEqual(slot);
            expect(peer.L1EntryCount).toBe(3);

            await new Promise(resolve => setTimeout(resolve, 1200));
            expect(await writer.GetTTL('ttl-query', 'RunQueryCache')).toBe(-2);
            expect(await writer.GetTTL('ttl-hash', CAT)).toBe(-2);
            expect(await peer.GetItem('ttl-query', 'RunQueryCache')).toBeNull();
            expect(await peer.GetItem('ttl-hash', CAT)).toBeNull();
            expect(await peer.GetItem('ttl-string', CAT)).toBe(views.get('ttl-string'));
            expect(peer.L1EntryCount).toBe(1);
        } finally {
            await provider.Remove('ttl-string', CAT);
            await Promise.all([writer.Disconnect(), peer.Disconnect()]);
        }
    });

    it('lists and clears a category with SCAN, leaving other categories alone', async () => {
        await provider.SetItem('G7|a', 1, CAT, { IndexGroup: 'G7' });
        await provider.SetItem('other', 1, 'Metadata');
        await raw.sadd(`${prefix}:__categories__:${CAT}`, 'G7|a');   // set left by an older version

        expect(await provider.GetCategoryKeys(CAT)).toContain('G7|a');

        await provider.ClearCategory(CAT);

        expect(await raw.keys(`${prefix}:${CAT}:*`)).toEqual([]);
        expect(await raw.keys(`${prefix}:__group__:${CAT}:*`)).toEqual([]);
        expect(await raw.exists(`${prefix}:__categories__:${CAT}`)).toBe(0);
        expect(await provider.GetItem('other', 'Metadata')).toBe(1);
    });

    /**
     * A write racing a category clear must not leave a live entry that no index group lists — a save on
     * another server finds slots only through the group, so such an entry is served stale until it
     * expires. The write is injected right after the clear's FIRST scan: with entries scanned first,
     * that lands between the two scans, its entry escapes the entry scan while its group is scanned
     * and deleted. With groups deleted first, every landing point leaves entry and index consistent.
     */
    it('a write racing a category clear never leaves a live entry missing from its index group', async () => {
        await provider.SetItem('existing', { v: 1 }, 'RaceCat', { IndexGroup: 'Widgets' });
        const internals = provider as unknown as { scanKeys: (pattern: string) => Promise<string[]> };
        const realScan = internals.scanKeys.bind(provider);
        let injected = false;
        internals.scanKeys = async (pattern: string) => {
            const keys = await realScan(pattern);
            if (!injected) {
                injected = true;
                await provider.SetItem('racer', { v: 2 }, 'RaceCat', { IndexGroup: 'Widgets' });
            }
            return keys;
        };
        try {
            expect((await provider.ClearCategoryChecked('RaceCat')).Ok).toBe(true);
        } finally {
            internals.scanKeys = realScan;
        }

        const racerIsLive = (await provider.GetItem('racer', 'RaceCat')) !== null;
        const indexed = await provider.GetIndexGroupKeys('RaceCat', 'Widgets');
        // Either the racer was cleared along with the rest, or it survived AND is still indexed.
        expect(!racerIsLive || indexed.includes('racer')).toBe(true);
    });

    it('ClearSharedCacheCategories: a dry run counts without deleting; a clear deletes and notifies', async () => {
        await provider.SetItem('G8|a', 1, CAT, { IndexGroup: 'G8' });
        await provider.SetItem('meta', 1, 'ClearTest');
        const connection = { url: REDIS_URL, keyPrefix: prefix };

        const dry = await ClearSharedCacheCategories({ Connection: connection, Categories: [CAT, 'ClearTest'], DryRun: true });
        expect(dry).toEqual([{ Category: CAT, KeyCount: 1, Ok: true, Error: undefined }, { Category: 'ClearTest', KeyCount: 1, Ok: true, Error: undefined }]);
        expect(await raw.exists(`${prefix}:${CAT}:G8|a`)).toBe(1);

        const listener = new Redis(REDIS_URL!);
        const heard: string[] = [];
        await listener.subscribe(`${prefix}:__pubsub__`);
        listener.on('message', (_c: string, m: string) => heard.push(JSON.parse(m).Category + '/' + JSON.parse(m).Action));
        try {
            const done = await ClearSharedCacheCategories({ Connection: connection, Categories: [CAT, 'ClearTest'] });
            expect(done.map(d => d.KeyCount)).toEqual([1, 1]);
            expect(await raw.keys(`${prefix}:${CAT}:*`)).toEqual([]);
            expect(await raw.exists(`${prefix}:ClearTest:meta`)).toBe(0);
            await new Promise(resolve => setTimeout(resolve, 200));
            expect(heard).toEqual([`${CAT}/category_cleared`, 'ClearTest/category_cleared']);
        } finally {
            await listener.quit();
        }
    });

    it('ClearSharedCacheCategories throws when Redis cannot be reached', async () => {
        await expect(ClearSharedCacheCategories({ Connection: { url: 'redis://127.0.0.1:1', keyPrefix: prefix, maxRetries: 0 } }))
            .rejects.toThrow('did not answer PING');
    });

    /** Subscribes to the prefix's notices; returns what was heard as "Category/Action/Key". */
    async function listen(): Promise<{ heard: string[]; stop: () => Promise<void> }> {
        const listener = new Redis(REDIS_URL!);
        const heard: string[] = [];
        await listener.subscribe(`${prefix}:__pubsub__`);
        listener.on('message', (_c: string, m: string) => {
            const event = JSON.parse(m) as { Category: string; Action: string; CacheKey: string };
            heard.push(`${event.Category}/${event.Action}/${event.CacheKey}`);
        });
        return { heard, stop: async () => { await listener.quit(); } };
    }

    it('ClearSharedCacheCategories with no categories also removes the metadata snapshot, timestamps last', async () => {
        await provider.SetItem('SNAP|a', 1, CAT);
        await provider.SetItem('___MJCore_Metadata_AllMetadata', 'x', 'default');
        await provider.SetItem('___MJCore_Metadata_Timestamps', 'y', 'default');
        await provider.SetItem('unrelated-default', 1, 'default');
        const { heard, stop } = await listen();
        try {
            const done = await ClearSharedCacheCategories({ Connection: { url: REDIS_URL, keyPrefix: prefix } });
            expect(done.find(d => d.Category === 'default')).toEqual({ Category: 'default', KeyCount: 2, Ok: true });
            expect(await provider.GetItem('___MJCore_Metadata_Timestamps', 'default')).toBeNull();
            expect(await provider.GetItem('unrelated-default', 'default')).toBe(1);
            await new Promise(resolve => setTimeout(resolve, 200));
            const snapshot = heard.filter(h => h.startsWith('default/'));
            expect(snapshot[snapshot.length - 1]).toBe('default/removed/___MJCore_Metadata_Timestamps');
        } finally {
            await stop();
        }
    });

    it('ClearSharedCacheCategories removes the snapshot with explicit categories only when asked', async () => {
        await provider.SetItem('___MJCore_Metadata_Timestamps', 'y', 'default');
        const connection = { url: REDIS_URL, keyPrefix: prefix };
        const without = await ClearSharedCacheCategories({ Connection: connection, Categories: [CAT] });
        expect(without.map(r => r.Category)).toEqual([CAT]);
        expect(without.every(r => r.Ok)).toBe(true);
        expect(await provider.GetItem('___MJCore_Metadata_Timestamps', 'default')).toBe('y');

        const withSnapshot = await ClearSharedCacheCategories({ Connection: connection, Categories: [CAT], IncludeMetadataSnapshot: true });
        expect(withSnapshot).toEqual([{ Category: CAT, KeyCount: 0, Ok: true, Error: undefined }, { Category: 'default', KeyCount: 1, Ok: true }]);
        expect(await provider.GetItem('___MJCore_Metadata_Timestamps', 'default')).toBeNull();
    });

    it('renews a held lock so work outlasting the TTL is not overtaken', async () => {
        // The lock's own TTL is 10 s; this work runs past a renewal interval and must still hold it.
        const start = Date.now();
        await provider.WithKeyLock('renewed', 'LockTest', async () => {
            await new Promise(resolve => setTimeout(resolve, 3500));
        });
        expect(Date.now() - start).toBeGreaterThanOrEqual(3500);

        // A second holder can take it immediately afterwards: the release still worked.
        const other = new RedisLocalStorageProvider({ url: REDIS_URL, keyPrefix: prefix, enableLogging: false });
        try {
            await expect(other.WithKeyLock('renewed', 'LockTest', async () => 'ok')).resolves.toBe('ok');
        } finally {
            await other.Disconnect();
        }
    }, 20000);

    it('a lease can be renewed by its holder and by nobody else', async () => {
        const other = new RedisLocalStorageProvider({ url: REDIS_URL, keyPrefix: prefix, enableLogging: false });
        try {
            expect(await provider.TryAcquireLease('renew-probe', 2000)).toBe(true);
            expect(await provider.RenewLease('renew-probe', 5000)).toBe(true);
            // Another process never held it, so it cannot renew it.
            expect(await other.RenewLease('renew-probe', 5000)).toBe(false);
            // …and cannot claim it while the renewal keeps it alive.
            expect(await other.TryAcquireLease('renew-probe', 1000)).toBe(false);
        } finally {
            await provider.ReleaseLease('renew-probe');
            await other.Disconnect();
        }
    });

    /**
     * The owner check inside the release and renew scripts — `GET key == token` before acting.
     *
     * The test above cannot reach it: a process that never acquired the lease has no token, so
     * `RenewLease` returns false in JavaScript before the script runs. The case the check exists for
     * is a STALE holder: its lease expired mid-work, another process took it, and the original then
     * renews or releases with the token it still has. Without the check that renew extends — and that
     * release deletes — the NEW owner's key, so two processes believe they hold it. Both scripts are
     * shared with WithKeyLock's renewal and release, so this pins the lock path too.
     */
    it("a stale holder cannot renew or release a lease another process has since taken", async () => {
        const other = new RedisLocalStorageProvider({ url: REDIS_URL, keyPrefix: prefix, enableLogging: false });
        const key = `${prefix}:__lease__:stale-probe`;
        try {
            expect(await provider.TryAcquireLease('stale-probe', 300)).toBe(true);
            await new Promise(resolve => setTimeout(resolve, 450));      // the first holder's lease expires
            expect(await other.TryAcquireLease('stale-probe', 5000)).toBe(true);
            const newOwnersToken = await raw.get(key);
            expect(newOwnersToken).not.toBeNull();

            // The stale holder still has its old token, so these DO reach the scripts.
            expect(await provider.RenewLease('stale-probe', 60000)).toBe(false);
            const ttlAfterStaleRenew = await raw.pttl(key);
            expect(ttlAfterStaleRenew).toBeLessThanOrEqual(5000);        // not extended to 60s

            await provider.ReleaseLease('stale-probe');
            expect(await raw.get(key)).toBe(newOwnersToken);             // the new owner's lease survives
        } finally {
            await other.ReleaseLease('stale-probe');
            await other.Disconnect();
        }
    });

    it('WithKeyLock serializes read-modify-writes from two providers (no lost updates)', async () => {
        const other = new RedisLocalStorageProvider({ url: REDIS_URL, keyPrefix: prefix, enableLogging: false });
        try {
            await provider.SetItem('counter', 0, 'LockTest');
            const bump = async (p: RedisLocalStorageProvider) => {
                for (let i = 0; i < 25; i++) {
                    await p.WithKeyLock('counter', 'LockTest', async () => {
                        const n = (await p.GetItem<number>('counter', 'LockTest')) ?? 0;
                        await new Promise(resolve => setTimeout(resolve, 1));   // widen the race window
                        await p.SetItem('counter', n + 1, 'LockTest');
                    });
                }
            };
            await Promise.all([bump(provider), bump(other)]);
            expect(await provider.GetItem<number>('counter', 'LockTest')).toBe(50);
            expect(await raw.exists(`${prefix}:__lock__:LockTest:counter`)).toBe(0);
        } finally {
            await other.Disconnect();
        }
    });

    it('WithKeyLock releases the lock when the work throws, and never releases a lock it does not hold', async () => {
        await expect(provider.WithKeyLock('k1', 'LockTest', async () => { throw new Error('boom'); })).rejects.toThrow('boom');
        expect(await raw.exists(`${prefix}:__lock__:LockTest:k1`)).toBe(0);

        // Someone else holds k2: our timed-out attempt must leave their lock in place.
        await raw.set(`${prefix}:__lock__:LockTest:k2`, 'someone-else', 'PX', 20000);
        const ran = vi.fn();
        await expect(provider.WithKeyLock('k2', 'LockTest', async () => ran())).rejects.toThrow('timed out');
        expect(ran).not.toHaveBeenCalled();
        expect(await raw.get(`${prefix}:__lock__:LockTest:k2`)).toBe('someone-else');
    }, 15000);

    it('TryAcquireLease grants a lease to one of several processes until it expires', async () => {
        const other = new RedisLocalStorageProvider({ url: REDIS_URL, keyPrefix: prefix, enableLogging: false });
        try {
            const claims = await Promise.all([provider, other, provider, other].map(p => p.TryAcquireLease('sweep:Test', 300)));
            expect(claims.filter(Boolean)).toHaveLength(1);
            const ttl = await raw.pttl(`${prefix}:__lease__:sweep:Test`);
            expect(ttl).toBeGreaterThan(0);
            expect(ttl).toBeLessThanOrEqual(300);
            await new Promise(resolve => setTimeout(resolve, 350));
            expect(await other.TryAcquireLease('sweep:Test', 300)).toBe(true);

            // Release ends only a lease the caller holds.
            expect(await provider.TryAcquireLease('warmup:Test', 60000)).toBe(true);
            await other.ReleaseLease('warmup:Test');
            expect(await raw.exists(`${prefix}:__lease__:warmup:Test`)).toBe(1);
            await provider.ReleaseLease('warmup:Test');
            expect(await raw.exists(`${prefix}:__lease__:warmup:Test`)).toBe(0);
            expect(await other.TryAcquireLease('warmup:Test', 60000)).toBe(true);
        } finally {
            await other.Disconnect();
        }
    });
});

