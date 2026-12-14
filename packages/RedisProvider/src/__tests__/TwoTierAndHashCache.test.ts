import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createHash } from 'crypto';
import { EventEmitter } from 'events';
import {
    RedisLocalStorageProvider,
    TwoTierCacheStorageProvider,
    TwoTierCacheConfig,
    ExtendedWriteOptions,
} from '../index.js';
import type { CacheChangedEvent, CacheRowDeltaPayload, CachedRunViewData } from '@memberjunction/core';
import { LocalCacheManager } from '@memberjunction/core';

// In-memory mock storage shared across clients
interface StreamEntry {
    id: string;
    fields: string[];
}

type SlotCallback = (error?: Error | null, value?: Awaited<ReturnType<RedisLocalStorageProvider['Client']['eval']>>) => void;

interface MockRedisState {
    digests: string[];
    digestFailures: Map<string, Error>;
    store: Map<string, string>;
    hashes: Map<string, Map<string, string>>;
    sets: Map<string, Set<string>>;
    ttls: Map<string, number>;
    streams: Map<string, StreamEntry[]>;
    pubsub: EventEmitter;
}

let mockState: MockRedisState;

function createFreshMockState(): MockRedisState {
    return {
        digests: [],
        digestFailures: new Map(),
        store: new Map(),
        hashes: new Map(),
        sets: new Map(),
        ttls: new Map(),
        streams: new Map(),
        pubsub: new EventEmitter(),
    };
}

// Mock ioredis constructor
vi.mock('ioredis', () => {
    return {
        default: class MockRedisClient {
            public on = vi.fn((event: string, handler: (...args: unknown[]) => void) => {
                if (event === 'connect' || event === 'ready') {
                    Promise.resolve().then(() => handler());
                }
                return this;
            });
            public once = vi.fn().mockReturnThis();
            public off = vi.fn().mockReturnThis();
            public removeAllListeners = vi.fn().mockReturnThis();

            public get = vi.fn((key: string) => {
                return Promise.resolve(mockState.store.get(key) ?? null);
            });

            public set = vi.fn((key: string, value: string, ...args: (string | number)[]) => {
                const nxIndex = args.indexOf('NX');
                if (nxIndex >= 0 && mockState.store.has(key)) {
                    return Promise.resolve(null);
                }
                const pxIndex = args.indexOf('PX');
                if (pxIndex >= 0) {
                    const ttlMs = Number(args[pxIndex + 1]);
                    mockState.ttls.set(key, Math.ceil(ttlMs / 1000));
                }
                mockState.store.set(key, value);
                return Promise.resolve('OK');
            });

            public setex = vi.fn((key: string, ttl: number, value: string) => {
                mockState.store.set(key, value);
                mockState.ttls.set(key, ttl);
                return Promise.resolve('OK');
            });

            public del = vi.fn((...keys: string[]) => {
                let count = 0;
                for (const k of keys) {
                    if (mockState.store.delete(k)) count++;
                    if (mockState.hashes.delete(k)) count++;
                    if (mockState.sets.delete(k)) count++;
                    if (mockState.streams.delete(k)) count++;
                }
                return Promise.resolve(count);
            });

            public mget = vi.fn((...keys: string[]) => {
                return Promise.resolve(keys.map(k => mockState.store.get(k) ?? null));
            });

            public exists = vi.fn((key: string) => {
                const has = mockState.store.has(key) || mockState.hashes.has(key) || mockState.sets.has(key);
                return Promise.resolve(has ? 1 : 0);
            });

            public ttl = vi.fn((key: string) => {
                return Promise.resolve(mockState.ttls.get(key) ?? -1);
            });

            public ping = vi.fn(() => Promise.resolve('PONG'));
            public quit = vi.fn(() => Promise.resolve('OK'));
            public disconnect = vi.fn();

            public incr = vi.fn((key: string) => {
                const current = parseInt(mockState.store.get(key) ?? '0', 10);
                const next = current + 1;
                mockState.store.set(key, String(next));
                return Promise.resolve(next);
            });

            public hset = vi.fn((key: string, ...args: (string | number)[]) => {
                let hash = mockState.hashes.get(key);
                if (!hash) {
                    hash = new Map();
                    mockState.hashes.set(key, hash);
                }
                for (let i = 0; i < args.length; i += 2) {
                    const f = String(args[i]);
                    const v = String(args[i + 1]);
                    hash.set(f, v);
                }
                return Promise.resolve(args.length / 2);
            });

            public hget = vi.fn((key: string, field: string) => {
                const hash = mockState.hashes.get(key);
                return Promise.resolve(hash?.get(field) ?? null);
            });

            public hgetall = vi.fn((key: string) => {
                const hash = mockState.hashes.get(key);
                if (!hash) return Promise.resolve({});
                const obj: Record<string, string> = {};
                for (const [k, v] of hash.entries()) {
                    obj[k] = v;
                }
                return Promise.resolve(obj);
            });

            public hdel = vi.fn((key: string, ...fields: string[]) => {
                const hash = mockState.hashes.get(key);
                if (!hash) return Promise.resolve(0);
                let removed = 0;
                for (const f of fields) {
                    if (hash.delete(f)) removed++;
                }
                return Promise.resolve(removed);
            });

            public hexists = vi.fn((key: string, field: string) => {
                const hash = mockState.hashes.get(key);
                return Promise.resolve(hash && hash.has(field) ? 1 : 0);
            });

            public xadd = vi.fn((key: string, ...args: (string | number)[]) => {
                let stream = mockState.streams.get(key);
                if (!stream) {
                    stream = [];
                    mockState.streams.set(key, stream);
                }
                let id = '*';
                let startIdx = 0;
                if (args[0] === 'MAXLEN') {
                    startIdx = 3;
                    id = String(args[startIdx]);
                    startIdx++;
                }
                const fieldPairs: string[] = [];
                for (let i = startIdx; i < args.length; i++) {
                    fieldPairs.push(String(args[i]));
                }
                const actualId = id === '*' ? `${Date.now()}-0` : id;
                stream.push({ id: actualId, fields: fieldPairs });
                return Promise.resolve(actualId);
            });

            public xrange = vi.fn((key: string, start: string, _end: string, _countFlag?: string, countVal?: number) => {
                const stream = mockState.streams.get(key);
                if (!stream) return Promise.resolve([]);
                const startSeq = parseInt(start.split('-')[0], 10);
                const matched: Array<[string, string[]]> = [];
                for (const entry of stream) {
                    const entrySeq = parseInt(entry.id.split('-')[0], 10);
                    if (entrySeq >= startSeq) {
                        matched.push([entry.id, entry.fields]);
                        if (countVal && matched.length >= countVal) break;
                    }
                }
                return Promise.resolve(matched);
            });

            public xrevrange = vi.fn((key: string, _end: string, _start: string, _countFlag?: string, countVal?: number) => {
                const stream = mockState.streams.get(key);
                if (!stream || stream.length === 0) return Promise.resolve([]);
                const reversed = [...stream].reverse();
                const matched: Array<[string, string[]]> = [];
                for (const entry of reversed) {
                    matched.push([entry.id, entry.fields]);
                    if (countVal && matched.length >= countVal) break;
                }
                return Promise.resolve(matched);
            });

            public eval = vi.fn((script: string, numKeys: number, ...args: (string | number)[]) => {
                // 1. EnsureClusterEpochId
                if (script.includes("ARGV[1]") && script.includes("return v")) {
                    const key = String(args[0]);
                    const newUuid = String(args[1]);
                    const existing = mockState.store.get(key);
                    if (existing) return Promise.resolve(existing);
                    mockState.store.set(key, newUuid);
                    return Promise.resolve(newUuid);
                }

                // 2. AppendSequencedStreamEntry
                if (script.includes("INCR") && script.includes("XADD")) {
                    const seqKey = String(args[0]);
                    const streamKey = String(args[1]);
                    const payloadJson = String(args[3]);
                    const current = parseInt(mockState.store.get(seqKey) ?? '0', 10);
                    const next = current + 1;
                    mockState.store.set(seqKey, String(next));
                    let stream = mockState.streams.get(streamKey);
                    if (!stream) {
                        stream = [];
                        mockState.streams.set(streamKey, stream);
                    }
                    const entryId = `${next}-0`;
                    stream.push({ id: entryId, fields: ['seq', String(next), 'payload', payloadJson] });
                    return Promise.resolve(next);
                }

                // 3. GetRunViewSlot (inspect string vs hash)
                if (script.includes("GET_RUNVIEW_SLOT_SCRIPT") || (script.includes("HGETALL") && script.includes("TYPE"))) {
                    const key = String(args[0]);
                    const ttl = mockState.ttls.get(key);
                    const pttl = ttl == null ? -1 : ttl * 1000;
                    if (mockState.hashes.has(key)) {
                        const hash = mockState.hashes.get(key)!;
                        const arr: string[] = [];
                        for (const [f, v] of hash.entries()) {
                            arr.push(f, v);
                        }
                        return Promise.resolve(['h', arr, pttl]);
                    }
                    if (mockState.store.has(key)) {
                        return Promise.resolve(['s', mockState.store.get(key)!, pttl]);
                    }
                    return Promise.resolve(null);
                }

                // 4. ApplyRunViewRowDelta
                if (script.includes("HEXISTS") && script.includes("delKeys")) {
                    const key = String(args[0]);
                    const payload = JSON.parse(String(args[1])) as {
                        delKeys: string[];
                        upserts: Array<{ k: string; v: string }>;
                        metaUpdates: Record<string, unknown>;
                    };
                    const hash = mockState.hashes.get(key);
                    if (!hash || !hash.has('__meta__')) {
                        return Promise.resolve(0);
                    }
                    const meta = JSON.parse(hash.get('__meta__')!) as {
                        rowOrder: string[];
                        maxUpdatedAt?: string;
                        lastVerifiedAt?: number;
                        totalRowCount?: number;
                        schemaHash?: string;
                    };

                    if (payload.metaUpdates) {
                        if (payload.metaUpdates.maxUpdatedAt) meta.maxUpdatedAt = payload.metaUpdates.maxUpdatedAt as string;
                        if (payload.metaUpdates.lastVerifiedAt) meta.lastVerifiedAt = payload.metaUpdates.lastVerifiedAt as number;
                        if (payload.metaUpdates.totalRowCount) meta.totalRowCount = payload.metaUpdates.totalRowCount as number;
                        if (payload.metaUpdates.schemaHash) meta.schemaHash = payload.metaUpdates.schemaHash as string;
                    }

                    if (!meta.rowOrder) meta.rowOrder = [];

                    // Apply deletes
                    for (const delK of payload.delKeys) {
                        hash.delete(delK);
                        meta.rowOrder = meta.rowOrder.filter(k => k !== delK);
                    }

                    // Apply upserts
                    for (const item of payload.upserts) {
                        if (!hash.has(item.k)) {
                            meta.rowOrder.push(item.k);
                        }
                        hash.set(item.k, item.v);
                    }

                    hash.set('__meta__', JSON.stringify(meta));
                    return Promise.resolve(1);
                }

                // Index-group prune script or add to group
                if (script.includes("SMEMBERS")) {
                    return Promise.resolve([]);
                }
                if (script.includes("SADD")) {
                    return Promise.resolve(1);
                }

                return Promise.resolve(0);
            });

            public pipeline = vi.fn(() => {
                const ops: Array<() => unknown> = [];
                let source = '';
                const pipe = {
                    pttl: vi.fn((key: string) => {
                        ops.push(() => mockState.ttls.has(key) ? mockState.ttls.get(key)! * 1000 : -1);
                        return pipe;
                    }),
                    set: vi.fn((key: string, value: string) => {
                        ops.push(() => { mockState.store.set(key, value); });
                        return pipe;
                    }),
                    setex: vi.fn((key: string, ttl: number, value: string) => {
                        ops.push(() => {
                            mockState.store.set(key, value);
                            mockState.ttls.set(key, ttl);
                        });
                        return pipe;
                    }),
                    del: vi.fn((key: string) => {
                        ops.push(() => {
                            mockState.store.delete(key);
                            mockState.hashes.delete(key);
                        });
                        return pipe;
                    }),
                    hset: vi.fn((key: string, ...args: (string | number)[]) => {
                        ops.push(() => {
                            let hash = mockState.hashes.get(key);
                            if (!hash) {
                                hash = new Map();
                                mockState.hashes.set(key, hash);
                            }
                            for (let i = 0; i < args.length; i += 2) {
                                hash.set(String(args[i]), String(args[i + 1]));
                            }
                        });
                        return pipe;
                    }),
                    expire: vi.fn((key: string, ttl: number) => {
                        ops.push(() => { mockState.ttls.set(key, ttl); });
                        return pipe;
                    }),
                    eval: vi.fn((script: string, count: number, ...args: (string | number | SlotCallback)[]) => {
                        source = script;
                        const callback = args.find(arg => typeof arg === 'function');
                        ops.push(async () => {
                            const value = await this.eval(script, count, ...args.filter(arg => typeof arg !== 'function'));
                            callback?.(null, value);
                            return value;
                        });
                        return pipe;
                    }),
                    evalsha: vi.fn((digest: string, count: number, key: string, callback: SlotCallback) => {
                        mockState.digests.push(digest);
                        ops.push(async () => {
                            const failure = mockState.digestFailures.get(key);
                            if (failure) {
                                callback(failure);
                                throw failure;
                            }
                            const value = await this.eval(source, count, key);
                            callback(null, value);
                            return value;
                        });
                        return pipe;
                    }),
                    exec: vi.fn(() => Promise.all(ops.map(async op => {
                        try {
                            return [null, (await op()) ?? null];
                        } catch (error) {
                            return [error, null];
                        }
                    }))),
                };
                return pipe;
            });

            public multi = vi.fn(() => this.pipeline());

            public publish = vi.fn((channel: string, message: string) => {
                mockState.pubsub.emit(channel, message);
                return Promise.resolve(1);
            });

            public subscribe = vi.fn((channel: string) => {
                mockState.pubsub.on(channel, (msg: string) => {
                    this.on.mock.calls
                        .filter(call => call[0] === 'message')
                        .forEach(call => {
                            (call[1] as (c: string, m: string) => void)(channel, msg);
                        });
                });
                return Promise.resolve('OK');
            });

            // Category clears scan for a literal prefix followed by '*'.
            public scan = vi.fn((_cursor: string, _match: string, pattern: string) => {
                const keys = [...mockState.store.keys(), ...mockState.hashes.keys(), ...mockState.sets.keys()];
                return Promise.resolve(['0', keys.filter(key => key.startsWith(pattern.slice(0, -1)))]);
            });
        },
    };
});

describe('TwoTierAndHashCache (Wave 4.4)', () => {
    beforeEach(() => {
        mockState = createFreshMockState();
    });

    describe('RedisLocalStorageProvider (HASH storage for RunViewCache)', () => {
        it('writes RunView slots as Redis HASH preserving rowOrder when useHashForRunViewSlots is true', async () => {
            const provider = new RedisLocalStorageProvider({
                keyPrefix: 'test',
                useHashForRunViewSlots: true,
            });

            const rows = [
                { ID: '11111111-1111-1111-1111-111111111111', Name: 'Alpha', Age: 25 },
                { ID: '22222222-2222-2222-2222-222222222222', Name: 'Beta', Age: 30 },
                { ID: '33333333-3333-3333-3333-333333333333', Name: 'Gamma', Age: 35 },
            ];

            const envelope: CachedRunViewData = {
                results: rows,
                maxUpdatedAt: '2026-11-10T12:00:00Z',
                totalRowCount: 3,
                schemaHash: 'hash-abc',
            };

            await provider.SetItem('users-view', envelope, 'RunViewCache');

            // Verify written as Redis HASH
            const fullKey = 'test:RunViewCache:users-view';
            const hash = mockState.hashes.get(fullKey);
            expect(hash).toBeDefined();
            expect(hash!.has('__meta__')).toBe(true);

            const meta = JSON.parse(hash!.get('__meta__')!) as {
                v: number;
                primaryKeyFields: string[];
                rowOrder: string[];
                schemaHash: string;
            };
            expect(meta.v).toBe(1);
            expect(meta.primaryKeyFields).toEqual(['ID']);
            expect(meta.rowOrder).toEqual([
                'r:11111111-1111-1111-1111-111111111111',
                'r:22222222-2222-2222-2222-222222222222',
                'r:33333333-3333-3333-3333-333333333333',
            ]);

            // Reconstruct via GetItem in exact order
            const fetched = await provider.GetItem<CachedRunViewData>('users-view', 'RunViewCache');
            expect(fetched).not.toBeNull();
            expect(fetched!.results).toEqual(rows);
            expect(fetched!.totalRowCount).toBe(3);
            expect(fetched!.schemaHash).toBe('hash-abc');
        });

        it.each([false, true])('writes all chunks in one transaction separate from group registration (cluster=$0)', async cluster => {
            const redis = new RedisLocalStorageProvider({ keyPrefix: 'test', useHashForRunViewSlots: true });
            redis.Client.isCluster = cluster;
            const slot = { results: Array.from({ length: 1001 }, (_, ID) => ({ ID })), maxUpdatedAt: '' };
            const write = redis.SetItem('chunked', slot, 'RunViewCache', { IndexGroup: 'views', TTLSeconds: 60 });
            expect(redis.Client.multi).toHaveBeenCalledTimes(1);
            expect(redis.Client.eval).toHaveBeenCalledTimes(cluster ? 0 : 1);
            await write;
            expect(redis.Client.eval).toHaveBeenCalledWith(
                expect.stringContaining('SADD'), 1, 'test:__group__:RunViewCache:views', 'chunked', 60
            );
            expect(mockState.ttls.get('test:RunViewCache:chunked')).toBe(60);
            expect(await redis.GetItem('chunked', 'RunViewCache')).toEqual(slot);
        });

        it.each([false, true])('publishes committed hashes even if group registration fails (cluster=$0)', async cluster => {
            const redis = new RedisLocalStorageProvider({
                keyPrefix: 'test', useHashForRunViewSlots: true, enablePubSub: true, enableLogging: false,
            });
            redis.Client.isCluster = cluster;
            const slot = { results: [{ ID: 1 }], maxUpdatedAt: '' };
            const register = vi.spyOn(redis.Client, 'eval').mockRejectedValueOnce(new Error('group unavailable'));
            await redis.SetItem('written', slot, 'RunViewCache', { IndexGroup: 'views' });
            expect(register).toHaveBeenCalledWith(
                expect.stringContaining('SADD'), 1, 'test:__group__:RunViewCache:views', 'written', expect.any(Number)
            );
            expect(await redis.GetItem('written', 'RunViewCache')).toEqual(slot);
            expect(redis.Client.publish).toHaveBeenCalledTimes(1);
            expect(redis.Client.publish).toHaveBeenCalledWith(expect.any(String), expect.stringContaining('"Action":"set"'));
            await redis.Disconnect();
        });

        it('falls back to full notifications when Redis denies the transactional expiry check', async () => {
            const redis = new RedisLocalStorageProvider({ keyPrefix: 'test', enablePubSub: true, enableLogging: false });
            const blocked = redis.Client.multi();
            vi.spyOn(blocked, 'exec').mockRejectedValueOnce(Object.assign(new Error('EXECABORT'), {
                previousErrors: [new Error('NOPERM pttl')],
            }));
            const multi = vi.spyOn(redis.Client, 'multi').mockClear().mockReturnValueOnce(blocked);
            const slot = { results: [{ ID: 1 }], maxUpdatedAt: '' };
            const hints = { pubSubAction: 'row_delta' as const, pubSubData: '{}', TTLSeconds: 1 };
            await redis.SetItem('first', slot, 'RunViewCache', hints);
            await redis.SetItem('next', slot, 'RunViewCache', hints);
            expect(await redis.GetItem('first', 'RunViewCache')).toEqual(slot);
            expect(await redis.GetItem('next', 'RunViewCache')).toEqual(slot);
            expect(multi).toHaveBeenCalledTimes(1);
            expect(redis.Client.publish).toHaveBeenCalledTimes(2);
            expect(redis.Client.publish).toHaveBeenNthCalledWith(1, expect.any(String), expect.stringContaining('"Action":"set"'));
            expect(redis.Client.publish).toHaveBeenNthCalledWith(2, expect.any(String), expect.stringContaining('"Action":"set"'));
            await redis.Disconnect();
        });

        it.each(['missing', 'malformed', 'extra', 'duplicate order', 'missing order', 'null row'])(
            'rejects a hash with %s in single and batch reads', async fault => {
                const redis = new RedisLocalStorageProvider({ keyPrefix: 'test', useHashForRunViewSlots: true });
                const slot = { results: [{ ID: 1 }, { ID: 2 }], maxUpdatedAt: '' };
                await redis.SetItem('bad', slot, 'RunViewCache');
                await redis.SetItem('good', slot, 'RunViewCache');
                const hash = mockState.hashes.get('test:RunViewCache:bad')!;
                if (fault === 'missing') hash.delete('r:1');
                if (fault === 'malformed') hash.set('r:1', '{');
                if (fault === 'extra') hash.set('r:3', '{"ID":3}');
                if (fault === 'duplicate order') hash.set('__meta__', '{"rowOrder":["r:1","r:1"]}');
                if (fault === 'missing order') hash.set('__meta__', '{}');
                if (fault === 'null row') hash.set('r:1', 'null');

                expect.soft(await redis.GetItem('bad', 'RunViewCache')).toBeNull();
                const batch = await redis.GetItems(['bad', 'good'], 'RunViewCache');
                expect(batch.get('good')).toEqual(slot);
                expect(batch.get('bad')).toBeNull();
            }
        );

        it.each([
            { fields: ['ID'], rows: [{ ID: 'Abc' }, { ID: 'abc' }], key: 'r:abc' },
            { fields: ['A', 'B'], rows: [{ A: 'a\u001fb', B: 'c' }, { A: 'a', B: 'b\u001fc' }], key: 'r:a\u001fb\u001fc' },
        ])('rejects legacy collisions in $fields and writes lossless strings', async ({ fields, rows, key }) => {
            const redis = new RedisLocalStorageProvider({ keyPrefix: 'test', useHashForRunViewSlots: true });
            mockState.hashes.set('test:RunViewCache:legacy', new Map([
                ['__meta__', JSON.stringify({ rowOrder: [key, key] })],
                [key, JSON.stringify(rows[1])],
            ]));
            expect(await redis.GetItem('legacy', 'RunViewCache')).toBeNull();
            const slot = { results: rows, maxUpdatedAt: '' };
            await redis.SetItem('fresh', slot, 'RunViewCache', { PrimaryKeyFields: fields });
            const batch = await redis.GetItems(['legacy', 'fresh'], 'RunViewCache');
            expect(batch.get('legacy')).toBeNull();
            expect(batch.get('fresh')).toEqual(slot);
        });

        it('preserves an empty hash including Redis Lua cjson encoding after a final deletion', async () => {
            const redis = new RedisLocalStorageProvider({ keyPrefix: 'test', useHashForRunViewSlots: true });
            const empty = { results: [], maxUpdatedAt: '' };
            await redis.SetItem('empty', empty, 'RunViewCache', { PrimaryKeyFields: ['ID'] });
            expect(await redis.GetItem('empty', 'RunViewCache')).toEqual(empty);
            mockState.hashes.get('test:RunViewCache:empty')!.set('__meta__', '{"rowOrder":{}}');
            expect((await redis.GetItems(['empty'], 'RunViewCache')).get('empty')).toEqual(empty);
        });

        it('supports composite primary keys and UUID case normalization in HASH fields', async () => {
            const provider = new RedisLocalStorageProvider({
                keyPrefix: 'test',
                useHashForRunViewSlots: true,
            });

            const rows = [
                { OrgID: 10, UserID: 'A0B1C2D3-E4F5-0123-4567-89ABCDEF0123', Role: 'Admin' },
                { OrgID: 10, UserID: 'B0C1D2E3-F4A5-0123-4567-89ABCDEF0124', Role: 'Member' },
            ];

            const writeOpts: ExtendedWriteOptions = {
                PrimaryKeyFields: ['OrgID', 'UserID'],
            };

            const envelope: CachedRunViewData = {
                results: rows,
                maxUpdatedAt: '2026-11-10T12:00:00Z',
                totalRowCount: 2,
            };

            await provider.SetItem('org-users', envelope, 'RunViewCache', writeOpts);

            const fullKey = 'test:RunViewCache:org-users';
            const hash = mockState.hashes.get(fullKey);
            expect(hash).toBeDefined();

            // Normalized lowercase UUID in composite row key
            const expectedKey = 'r:10\u001fa0b1c2d3-e4f5-0123-4567-89abcdef0123';
            expect(hash!.has(expectedKey)).toBe(true);

            // Apply delta with lowercase UUID to delete
            const delta: CacheRowDeltaPayload = {
                deletedPrimaryKeys: [{ OrgID: 10, UserID: 'a0b1c2d3-e4f5-0123-4567-89abcdef0123' }],
                upsertedRows: [],
                primaryKeyFields: ['OrgID', 'UserID'],
                maxUpdatedAt: '2026-11-10T12:05:00Z',
                rowCount: 1,
                totalRowCount: 1,
            };

            const applied = await provider.ApplyRunViewRowDelta('org-users', JSON.stringify(delta), envelope, writeOpts);
            expect(applied).toBe(true);

            // Deleted key is removed from hash
            expect(hash!.has(expectedKey)).toBe(false);

            const fetched = await provider.GetItem<CachedRunViewData>('org-users', 'RunViewCache');
            expect(fetched!.results.length).toBe(1);
            expect((fetched!.results[0] as Record<string, unknown>).Role).toBe('Member');
        });

        it('falls back to string storage when primary key fields cannot be determined or rows lack PK', async () => {
            const provider = new RedisLocalStorageProvider({
                keyPrefix: 'test',
                useHashForRunViewSlots: true,
            });

            // Aggregate-only rows with no ID or PrimaryKeyFields
            const aggEnvelope = {
                results: [{ Count: 42, TotalRevenue: 100000 }],
                maxUpdatedAt: '2026-11-10T12:00:00Z',
            };

            await provider.SetItem('aggs', aggEnvelope, 'RunViewCache');

            const fullKey = 'test:RunViewCache:aggs';
            // Stored in string store, not hash
            expect(mockState.hashes.has(fullKey)).toBe(false);
            expect(mockState.store.has(fullKey)).toBe(true);

            const fetched = await provider.GetItem<{ results: Array<{ Count: number }> }>('aggs', 'RunViewCache');
            expect(fetched).not.toBeNull();
            expect(fetched!.results[0].Count).toBe(42);
        });

        it('ApplyRunViewRowDelta returns false when slot is missing or stored as string', async () => {
            const provider = new RedisLocalStorageProvider({
                keyPrefix: 'test',
                useHashForRunViewSlots: true,
            });

            const delta: CacheRowDeltaPayload = {
                deletedPrimaryKeys: [],
                upsertedRows: [{ ID: '1', Name: 'New' }],
                primaryKeyFields: ['ID'],
                maxUpdatedAt: '2026-11-10T12:00:00Z',
                rowCount: 1,
                totalRowCount: 1,
            };

            // Slot doesn't exist yet in Redis
            const result = await provider.ApplyRunViewRowDelta('missing-slot', JSON.stringify(delta), {});
            expect(result).toBe(false);
        });
    });

    describe('RedisLocalStorageProvider Stream Helpers', () => {
        it('EnsureClusterEpochId creates and persists a cluster-wide epoch UUID', async () => {
            const provider = new RedisLocalStorageProvider({ keyPrefix: 'mj' });

            const epoch1 = await provider.EnsureClusterEpochId();
            expect(typeof epoch1).toBe('string');
            expect(epoch1.length).toBeGreaterThan(0);

            // Repeated call returns the exact same persistent UUID
            const epoch2 = await provider.EnsureClusterEpochId();
            expect(epoch2).toBe(epoch1);
            expect(provider.KeyPrefix).toBe('mj');
            expect(provider.RawClient).toBeDefined();
        });

        it('AppendSequencedStreamEntry and ReadSequencedStreamSince sequence events monotonically', async () => {
            const provider = new RedisLocalStorageProvider({ keyPrefix: 'test' });

            const seq1 = await provider.AppendSequencedStreamEntry('stream_seq', 'stream_events', 1000, JSON.stringify({ event: 'first' }));
            const seq2 = await provider.AppendSequencedStreamEntry('stream_seq', 'stream_events', 1000, JSON.stringify({ event: 'second' }));
            const seq3 = await provider.AppendSequencedStreamEntry('stream_seq', 'stream_events', 1000, JSON.stringify({ event: 'third' }));

            expect(seq1).toBe(1);
            expect(seq2).toBe(2);
            expect(seq3).toBe(3);

            // Read since seq 0
            const readAll = await provider.ReadSequencedStreamSince('stream_events', 0);
            expect(readAll.CurrentSequence).toBe(3);
            expect(readAll.Entries.length).toBe(3);
            expect(readAll.Entries[0].Sequence).toBe(1);
            expect(JSON.parse(readAll.Entries[0].PayloadJson).event).toBe('first');

            // Read since seq 2 (returns seq 3 only)
            const readTail = await provider.ReadSequencedStreamSince('stream_events', 2);
            expect(readTail.CurrentSequence).toBe(3);
            expect(readTail.Entries.length).toBe(1);
            expect(readTail.Entries[0].Sequence).toBe(3);
        });
    });

    describe('TwoTierCacheStorageProvider', () => {
        it.each([
            { category: 'RunViewCache', hash: true, batch: false },
            { category: 'RunViewCache', hash: true, batch: true },
            { category: 'RunViewCache', hash: false, batch: true },
            { category: 'RunQueryCache', hash: false, batch: false },
        ])('proves a fresh $category promotion (hash=$hash, batch=$batch) once per array', async ({ category, hash, batch }) => {
            const redis = new RedisLocalStorageProvider({ keyPrefix: 'test', useHashForRunViewSlots: hash });
            const peer = new TwoTierCacheStorageProvider(redis);
            const slot = {
                results: [{ ID: 'u1', Settings: { Theme: 'light' } }],
                maxUpdatedAt: '2026-11-10T10:00:00Z',
            };
            await redis.SetItem('view', slot, category);
            const read = () => peer.GetItem<typeof slot>('view', category);
            const promoted = batch ? (await peer.GetItems<typeof slot>(['view'], category)).get('view') : await read();
            expect(promoted?.results).toEqual(slot.results);
            expect(promoted!.results).not.toBe(slot.results);
            expect((await read())!.results).toBe(promoted!.results);
            expect(Object.isFrozen(promoted!.results[0].Settings)).toBe(true);
            expect(LocalCacheManager.IsFullyFrozenResultArray(slot.results)).toBe(false);
            expect(LocalCacheManager.IsFullyFrozenResultArray(promoted!.results)).toBe(true);

            peer.ClearL1();
            const reloaded = await read();
            expect(reloaded!.results).not.toBe(promoted!.results);
            expect(LocalCacheManager.IsFullyFrozenResultArray(reloaded!.results)).toBe(true);
            peer.Dispose();
        });

        it.each(['removed', 'set', 'category_cleared', 'row_delta'] as const)(
            'does not reinstall stale single or batched reads after a peer %s', async action => {
                const redis = new RedisLocalStorageProvider({ keyPrefix: 'test' });
                const onChange = vi.spyOn(redis, 'OnCacheChanged');
                const peer = new TwoTierCacheStorageProvider(redis);
                const slot = { results: [{ ID: 1 }], maxUpdatedAt: '2026-01-01T00:00:00Z' };
                await redis.SetItem('view', slot, 'RunViewCache');
                await redis.SetItem('other', slot, 'RunViewCache');

                // Mock Redis captures the GET and MGET snapshots synchronously, then resolves asynchronously.
                const one = peer.GetItem('view', 'RunViewCache');
                const many = peer.GetItems(['view', 'other'], 'RunViewCache');
                onChange.mock.calls[0][0]({
                    Category: 'RunViewCache', CacheKey: 'view', Action: action, Timestamp: Date.now(),
                    SourceServerId: 'peer', Data: action === 'row_delta' ? '{}' : undefined,
                });
                expect(await one).toBeNull();
                expect((await many).get('view')).toBeNull();
                expect(peer.HasL1Key('view', 'RunViewCache')).toBe(false);
                expect(peer.HasL1Key('other', 'RunViewCache')).toBe(action !== 'category_cleared');
                peer.Dispose();
            }
        );

        it('concurrent readers share the first promoted value and can all read an oversized value', async () => {
            const redis = new RedisLocalStorageProvider({ keyPrefix: 'test' });
            const slot = { results: [{ ID: 1 }], maxUpdatedAt: '2026-01-01T00:00:00Z' };
            await redis.SetItem('view', slot, 'RunViewCache');
            for (const peer of [new TwoTierCacheStorageProvider(redis), new TwoTierCacheStorageProvider(redis, { MaxL1Bytes: 1 })]) {
                const [one, many] = await Promise.all([
                    peer.GetItem('view', 'RunViewCache'),
                    peer.GetItems(['view'], 'RunViewCache'),
                ]);
                expect(one).toEqual(slot);
                expect(many.get('view')).toEqual(slot);
                if (peer.L1EntryCount) expect(many.get('view')).toBe(one);
                peer.Dispose();
            }
        });

        it('preserves warm and shared results when a batch exceeds the L1 byte limit', async () => {
            const redis = new RedisLocalStorageProvider({ keyPrefix: 'test' });
            const peer = new TwoTierCacheStorageProvider(redis, { MaxL1Bytes: 8 });
            const category = 'RunQueryCache';
            await peer.SetItem('a', 'AAAA', category);
            await redis.SetItem('b', 'BBBB', category);
            const get = vi.spyOn(redis, 'GetItems');
            const warm = await peer.GetItems(['a', 'b'], category);
            expect.soft([...warm]).toEqual([['a', 'AAAA'], ['b', 'BBBB']]);
            expect(peer.HasL1Key('a', category)).toBe(false);
            expect(peer.CurrentL1Bytes).toBe(8);

            peer.ClearL1();
            const owner = peer.GetItems(['a', 'b'], category);
            const one = peer.GetItem('a', category);
            const batch = peer.GetItems(['a', 'b'], category);
            expect(await owner).toEqual(warm);
            expect.soft(await one).toBe('AAAA');
            expect.soft([...(await batch)]).toEqual([['a', 'AAAA'], ['b', 'BBBB']]);
            expect(get).toHaveBeenCalledTimes(2);
            expect(peer.CurrentL1Bytes).toBe(8);
            expect(peer.L1EntryCount).toBe(1);
            peer.Dispose();
        });

        it('keeps input order and owned values when a pending key evicts them', async () => {
            const redis = new RedisLocalStorageProvider({ keyPrefix: 'test' });
            const peer = new TwoTierCacheStorageProvider(redis, { MaxL1Bytes: 8 });
            const category = 'RunQueryCache';
            await redis.SetItem('b', 'BBBB', category);
            let release!: () => void;
            vi.spyOn(redis.Client, 'eval').mockReturnValueOnce(new Promise(resolve => {
                release = () => resolve(['s', '"AAAA"', -1]);
            }));
            const first = peer.GetItem('a', category);
            const batch = peer.GetItems(['a', 'b', 'a'], category);
            expect(await peer.GetItem('b', category)).toBe('BBBB');
            release();
            expect(await first).toBe('AAAA');
            expect([...(await batch)]).toEqual([['a', 'AAAA'], ['b', 'BBBB']]);
            expect(peer.CurrentL1Bytes).toBe(8);
            expect([...(await peer.GetItems(['b', 'a'], category))]).toEqual([['b', 'BBBB'], ['a', 'AAAA']]);
            peer.Dispose();
        });

        it.each(['expiry', 'removed', 'category_cleared'] as const)(
            'discards a capacity-evicted batch snapshot on %s', async reason => {
                const redis = new RedisLocalStorageProvider({ keyPrefix: 'test' });
                const onChange = vi.spyOn(redis, 'OnCacheChanged');
                const peer = new TwoTierCacheStorageProvider(redis, { MaxL1Bytes: 8 });
                const category = 'RunQueryCache';
                const now = vi.spyOn(Date, 'now').mockReturnValue(10_000);
                await peer.SetItem('a', 'AAAA', category, 1);
                await redis.SetItem('b', 'BBBB', category);
                let release!: () => void;
                vi.spyOn(redis.Client, 'eval').mockReturnValueOnce(new Promise(resolve => { release = () => resolve(null); }));
                const slow = peer.GetItem('slow', category);
                const batch = peer.GetItems(['a', 'b', 'slow'], category);
                expect(await peer.GetItem('b', category)).toBe('BBBB');
                expect(peer.HasL1Key('a', category)).toBe(false);
                if (reason === 'expiry') now.mockReturnValue(11_000);
                else onChange.mock.calls[0][0]({
                    Category: category, CacheKey: 'a', Action: reason, Timestamp: Date.now(), SourceServerId: 'peer',
                });
                release();
                await slow;
                const result = await batch;
                expect(result.get('a')).toBeNull();
                expect(result.get('b')).toBe(reason === 'category_cleared' ? null : 'BBBB');
                peer.Dispose();
            }
        );

        it('leaves private scaffolding mutable and out of L1 on writes, concurrent reads and delta application', async () => {
            const redis = new RedisLocalStorageProvider({ keyPrefix: 'test', useHashForRunViewSlots: true });
            const peer = new TwoTierCacheStorageProvider(redis);
            const category = 'RunViewCache';
            const initial = { results: [{ ID: 1, Name: 'first' }], maxUpdatedAt: '' };
            await peer.SetItem('private', initial, category);
            const slot = { ...initial, results: [{ ID: 1, Name: 'mutable' }], providerInternalScaffolding: true };
            await peer.SetItem('private', slot, category);
            expect.soft(peer.HasL1Key('private', category)).toBe(false);
            expect.soft(Object.isFrozen(slot.results[0])).toBe(false);
            const [one, many] = await Promise.all([
                peer.GetItem<typeof slot>('private', category),
                peer.GetItems<typeof slot>(['private'], category),
            ]);
            expect(one).toEqual(slot);
            expect(many.get('private')).toEqual(slot);
            expect(one).not.toBe(many.get('private'));
            one!.results[0].Name = 'private edit';
            expect(many.get('private')!.results[0].Name).toBe('mutable');
            expect(peer.L1EntryCount).toBe(0);

            const updated = { ...slot, results: [{ ID: 1, Name: 'delta' }] };
            const delta: CacheRowDeltaPayload = {
                primaryKeyFields: ['ID'], upsertedRows: updated.results, deletedPrimaryKeys: [],
                rowCount: 1, totalRowCount: 1, maxUpdatedAt: '',
            };
            await peer.ApplyRunViewRowDelta('private', JSON.stringify(delta), updated);
            expect(Object.isFrozen(updated.results[0])).toBe(false);
            expect(peer.L1EntryCount).toBe(0);
            peer.Dispose();
        });

        it('walks children below a shallow-frozen DatasetCache root before sharing', async () => {
            const peer = new TwoTierCacheStorageProvider(new RedisLocalStorageProvider({ keyPrefix: 'test' }));
            const data = Object.freeze({ tables: [{ rows: [{ detail: { label: 'read only' } }] }] });
            await peer.SetItem('tables', data, 'DatasetCache');
            expect(await peer.GetItem('tables', 'DatasetCache')).toBe(data);
            expect(Object.isFrozen(data.tables[0].rows[0].detail)).toBe(true);
            peer.Dispose();
        });

        it('charges every dataset table including large rows between sample positions', async () => {
            const peer = new TwoTierCacheStorageProvider(new RedisLocalStorageProvider({ keyPrefix: 'test' }), {
                MaxL1Bytes: 16 * 1024,
            });
            const empty = { Results: [{ Results: [] }] };
            const write = vi.spyOn(peer.RedisProvider, 'SetItem').mockResolvedValue();
            await peer.SetItem('catalog', empty, 'DatasetCache');
            expect(peer.HasL1Key('catalog', 'DatasetCache')).toBe(true);
            const Results = Array.from({ length: 17 }, (_, index) => ({
                Results: index === 1 ? [{ Name: 'x'.repeat(32 * 1024) }] : [],
            }));
            await peer.SetItem('catalog', { Results }, 'DatasetCache');
            expect(write).toHaveBeenCalledTimes(2);
            expect(peer.CurrentL1Bytes).toBe(0);
            expect(peer.HasL1Key('catalog', 'DatasetCache')).toBe(false);
            peer.Dispose();
        });

        it('accounts for a short first row in an otherwise large array', async () => {
            const peer = new TwoTierCacheStorageProvider(new RedisLocalStorageProvider({ keyPrefix: 'test' }), {
                MaxL1Bytes: 1024 * 1024,
            });
            const payload = 'x'.repeat(20_000);
            const results = Array.from({ length: 1000 }, (_, ID) => ({ ID, Template: ID === 0 ? null : payload }));
            const write = vi.spyOn(peer.RedisProvider, 'SetItem').mockResolvedValue();
            await peer.SetItem('templates', { results }, 'RunViewCache');
            expect(write).toHaveBeenCalledOnce();
            expect(peer.CurrentL1Bytes).toBe(0);
            peer.Dispose();
        });

        it.each([
            { fields: ['ID'], rows: [{ ID: 'Abc' }, { ID: 'abc' }] },
            { fields: ['A', 'B'], rows: [{ A: 'org', B: 'Abc' }, { A: 'ORG', B: 'abc' }] },
            { fields: ['A', 'B'], rows: [{ A: 'a\u001fb', B: 'c' }, { A: 'a', B: 'b\u001fc' }] },
        ])('invalidates an ambiguous peer update even when the row count still matches ($fields)', async ({ fields, rows }) => {
            const redis = new RedisLocalStorageProvider({ keyPrefix: 'test', useHashForRunViewSlots: true });
            const changes = vi.spyOn(redis, 'OnCacheChanged');
            const peer = new TwoTierCacheStorageProvider(redis);
            await peer.SetItem('ambiguous', { results: rows }, 'RunViewCache', { PrimaryKeyFields: fields });
            const delta: CacheRowDeltaPayload = {
                primaryKeyFields: fields, upsertedRows: [{ ...rows[1], Name: 'updated' }], deletedPrimaryKeys: [],
                rowCount: 2, totalRowCount: 2, maxUpdatedAt: '',
            };
            changes.mock.calls[0][0]({
                Category: 'RunViewCache', CacheKey: 'ambiguous', Action: 'row_delta', Timestamp: Date.now(),
                SourceServerId: 'peer', Data: JSON.stringify(delta),
            });
            expect(peer.HasL1Key('ambiguous', 'RunViewCache')).toBe(false);
            peer.Dispose();
        });

        it('checks full identity on suffix collisions and falls back for non-ASCII case equivalents', async () => {
            const redis = new RedisLocalStorageProvider({ keyPrefix: 'test' });
            const changes = vi.spyOn(redis, 'OnCacheChanged');
            const peer = new TwoTierCacheStorageProvider(redis);
            const category = 'RunViewCache';
            const rows = ['one-1234', 'two-1234', 'K', 'last'].map(ID => ({ ID }));
            await peer.SetItem('suffixes', { results: rows }, category);
            for (const next of ['k', 'K']) {
                const delta: CacheRowDeltaPayload = {
                    primaryKeyFields: ['ID'], deletedPrimaryKeys: [],
                    upsertedRows: [{ ID: ' ONE-1234 ', Name: next }, { ID: next, Name: next }],
                    rowCount: rows.length, totalRowCount: rows.length, maxUpdatedAt: '',
                };
                changes.mock.calls[0][0]({
                    Category: category, CacheKey: 'suffixes', Action: 'row_delta', SourceServerId: 'peer',
                    Timestamp: Date.now(), Data: JSON.stringify(delta),
                });
                expect(peer.HasL1Key('suffixes', category)).toBe(true);
                const snapshot = await peer.GetItem<CachedRunViewData>('suffixes', category);
                expect(snapshot?.results).toEqual([delta.upsertedRows[0], rows[1], delta.upsertedRows[1], rows[3]]);
            }
            peer.Dispose();
        });

        it('retains untouched rows and applies removals before ordered writes on composite keys', async () => {
            const redis = new RedisLocalStorageProvider({ keyPrefix: 'test' });
            const changes = vi.spyOn(redis, 'OnCacheChanged');
            const peer = new TwoTierCacheStorageProvider(redis);
            const category = 'RunViewCache';
            const rows = [1, 2, 3, 4].map(index => ({ Org: 'ABC', Sequence: index, Name: 'old' }));
            await peer.SetItem('ordered', { results: rows, maxUpdatedAt: 'before' }, category);
            const delta: CacheRowDeltaPayload = {
                primaryKeyFields: ['Org', 'Sequence'],
                deletedPrimaryKeys: [{ Org: ' abc ', Sequence: '2' }, { Org: 'ABC', Sequence: 4 }],
                upsertedRows: [
                    { Org: 'abc', Sequence: 5, Name: 'first' },
                    { Org: 'ABC', Sequence: 2, Name: 'back' },
                    { Org: 'abc', Sequence: '3', Name: 'changed' },
                    { Org: 'ABC', Sequence: 5, Name: 'last' },
                ],
                rowCount: 4, totalRowCount: 15, maxUpdatedAt: 'after',
            };
            changes.mock.calls[0][0]({
                Category: category, CacheKey: 'ordered', Action: 'row_delta', SourceServerId: 'peer',
                Timestamp: Date.now(), Data: JSON.stringify(delta),
            });
            const result = await peer.GetItem<CachedRunViewData>('ordered', category);
            expect(result?.results).toEqual([rows[0], delta.upsertedRows[2], delta.upsertedRows[3], delta.upsertedRows[1]]);
            expect(result?.results[0]).toBe(rows[0]);
            expect(Object.isFrozen(result?.results)).toBe(true);
            expect(result?.results.every(Object.isFrozen)).toBe(true);
            expect(result?.maxUpdatedAt).toBe('after');
            expect(result?.totalRowCount).toBe(15);
            expect(rows.map(row => row.Name)).toEqual(['old', 'old', 'old', 'old']);
            peer.Dispose();
        });

        it.each([
            { fields: ['ID'], rows: [{ ID: 'a' }, { ID: ' A ' }], target: { ID: 'A' } },
            { fields: ['ID'], rows: [{ ID: 1 }, { ID: 2 }], target: { ID: null } },
            { fields: ['ID', 'B'], rows: [{ ID: 'A', B: 'b' }], target: { ID: 'A', B: 'b\u001fc' } },
        ])('evicts an entire batch on a missing, ambiguous or unencodable key ($target)', async ({ rows, fields, target }) => {
            const redis = new RedisLocalStorageProvider({ keyPrefix: 'test' });
            const changes = vi.spyOn(redis, 'OnCacheChanged');
            const peer = new TwoTierCacheStorageProvider(redis);
            await peer.SetItem('batch', { results: rows }, 'RunViewCache');
            const delta: CacheRowDeltaPayload = {
                primaryKeyFields: fields, deletedPrimaryKeys: [target], upsertedRows: [{ ID: 'added', B: 'valid' }],
                rowCount: rows.length + 1, totalRowCount: rows.length + 1, maxUpdatedAt: '',
            };
            changes.mock.calls[0][0]({
                Category: 'RunViewCache', CacheKey: 'batch', Action: 'row_delta', Timestamp: Date.now(),
                SourceServerId: 'peer', Data: JSON.stringify(delta),
            });
            expect(peer.HasL1Key('batch', 'RunViewCache')).toBe(false);
            expect(peer.CurrentL1Bytes).toBe(0);
            peer.Dispose();
        });

        it('drops stale delta hints when an incompatible slot requires a full rewrite', async () => {
            const redis = new RedisLocalStorageProvider({ keyPrefix: 'test', useHashForRunViewSlots: true });
            const peer = new TwoTierCacheStorageProvider(redis);
            const write = vi.spyOn(redis, 'SetItem');
            const updated = { results: [{ ID: 'abc' }], maxUpdatedAt: '' };
            const delta = JSON.stringify({
                primaryKeyFields: ['ID'], deletedPrimaryKeys: [{ ID: 'Abc' }], upsertedRows: [],
                rowCount: 1, totalRowCount: 1, maxUpdatedAt: '',
            });
            const normal = { PrimaryKeyFields: ['ID'], TTLSeconds: 30, IndexGroup: 'items' };
            const hints = { ...normal, pubSubAction: 'row_delta' as const, pubSubData: delta };
            await peer.ApplyRunViewRowDelta('resolved', delta, updated, hints);
            expect(write).toHaveBeenCalledWith('resolved', updated, 'RunViewCache', normal);
            expect(hints.pubSubAction).toBe('row_delta');
            peer.Dispose();
        });

        it('coalesces eight same-key reads, sharing only the frozen L1 entry', async () => {
            const redis = new RedisLocalStorageProvider({ keyPrefix: 'test' });
            const peer = new TwoTierCacheStorageProvider(redis);
            const category = 'RunViewCache';
            const slot = { results: [{ ID: 1 }], maxUpdatedAt: '' };
            await redis.SetItem('cold', slot, category);
            const get = vi.spyOn(redis, 'GetItem');
            const values = await Promise.all(Array.from({ length: 8 }, () => peer.GetItem<typeof slot>('cold', category)));
            expect(get).toHaveBeenCalledTimes(1);
            expect(values.every(value => value === values[0])).toBe(true);
            expect(Object.isFrozen(values[0]!.results[0])).toBe(true);
            peer.Dispose();
        });

        it('dispatches each owned batch before waiting for earlier overlapping reads', async () => {
            const redis = new RedisLocalStorageProvider({ keyPrefix: 'test' });
            const peer = new TwoTierCacheStorageProvider(redis);
            const category = 'RunViewCache';
            const slot = { results: [{ ID: 1 }], maxUpdatedAt: '' };
            for (const key of ['a', 'b', 'c']) await redis.SetItem(key, slot, category);
            await peer.SetItem('warm', slot, category);
            let release!: () => void;
            vi.spyOn(redis.Client, 'eval').mockReturnValueOnce(new Promise(resolve => {
                release = () => resolve(['s', JSON.stringify(slot), -1]);
            }));
            const get = vi.spyOn(redis, 'GetItem');
            const many = vi.spyOn(redis, 'GetItems');
            const first = peer.GetItem('a', category);
            const batch = peer.GetItems(['a', 'b', 'warm', 'b'], category);
            const overlap = peer.GetItems(['b', 'c', 'a'], category);
            const last = peer.GetItem('c', category);
            expect.soft(many.mock.calls.map(([keys]) => keys)).toEqual([['b'], ['c']]);
            expect.soft(get).toHaveBeenCalledTimes(1);
            // A follower of c must not wait on unrelated a or b.
            const c = await last;
            release();
            const [a, ab, bc] = await Promise.all([first, batch, overlap]);
            expect(ab.get('a')).toBe(a);
            expect(bc.get('a')).toBe(a);
            expect(ab.get('b')).toBe(bc.get('b'));
            expect(bc.get('c')).toBe(c);
            expect(ab.get('warm')).toBe(slot);
            expect(peer.L1EntryCount).toBe(4);
            peer.Dispose();
        });

        it('allows an immediate retry after a miss and rechecks TTL and replacements while a mixed batch waits', async () => {
            const redis = new RedisLocalStorageProvider({ keyPrefix: 'test' });
            const peer = new TwoTierCacheStorageProvider(redis);
            const category = 'RunQueryCache';
            const now = vi.spyOn(Date, 'now').mockReturnValue(10_000);
            await peer.SetItem('warm', 'old', category);
            await redis.SetItem('expires', 'short-lived', category, 1);
            let release!: () => void;
            vi.spyOn(redis.Client, 'eval').mockReturnValueOnce(new Promise(resolve => {
                release = () => resolve(['s', '"slow"', -1]);
            }));
            const slow = peer.GetItem('slow', category);
            const batch = peer.GetItems(['slow', 'missing', 'warm', 'expires'], category);
            expect(await peer.GetItem('missing', category)).toBeNull();
            await redis.SetItem('missing', 'now present', category);
            expect.soft(await peer.GetItem('missing', category)).toBe('now present');
            await peer.SetItem('warm', 'new', category);
            now.mockReturnValue(11_000);
            release();
            await slow;
            const result = await batch;
            expect(result.get('expires')).toBeNull();
            expect(result.get('warm')).toBe('new');
            expect(result.get('missing')).toBe('now present');
            peer.Dispose();
        });

        it('never shares a mutable direct response without a verified lease', async () => {
            const redis = new RedisLocalStorageProvider({ keyPrefix: 'test', enableLogging: false });
            const peer = new TwoTierCacheStorageProvider(redis);
            const category = 'RunQueryCache';
            const row = { results: [{ ID: 1 }] };
            await redis.SetItem('direct', row, category);
            vi.spyOn(redis.Client, 'eval').mockRejectedValueOnce(new Error('NOPERM eval'));
            expect(await peer.GetItem('direct', category)).toBeNull();
            const [first, second, batch] = await Promise.all([
                peer.GetItem<typeof row>('direct', category),
                peer.GetItem<typeof row>('direct', category),
                peer.GetItems<typeof row>(['direct'], category),
            ]);
            first!.results[0].ID = 2;
            expect(second).toEqual(row);
            expect(batch.get('direct')).toEqual(row);
            expect(second).not.toBe(batch.get('direct'));
            expect(peer.L1EntryCount).toBe(0);
            peer.Dispose();
        });

        it('settles followers after an unexpected batch rejection and permits a fresh read', async () => {
            const redis = new RedisLocalStorageProvider({ keyPrefix: 'test' });
            const peer = new TwoTierCacheStorageProvider(redis);
            const category = 'RunQueryCache';
            await redis.SetItem('retry', 'fresh', category);
            const get = vi.spyOn(redis, 'GetItem');
            vi.spyOn(redis, 'GetItems').mockRejectedValueOnce(new Error('read failed'));
            const owner = peer.GetItems(['retry'], category);
            const follower = peer.GetItem('retry', category);
            await expect(owner).rejects.toThrow('read failed');
            expect(await follower).toBeNull();
            expect(get).not.toHaveBeenCalled();
            expect(await peer.GetItem('retry', category)).toBe('fresh');
            expect(get).toHaveBeenCalledTimes(1);
            peer.Dispose();
        });

        it('keeps old completions out of a newer promotion generation', async () => {
            const redis = new RedisLocalStorageProvider({ keyPrefix: 'test' });
            const peer = new TwoTierCacheStorageProvider(redis);
            const category = 'RunQueryCache';
            const get = vi.spyOn(redis, 'GetItem');
            await redis.SetItem('key', 'old', category);
            const before = [peer.GetItem('key', category), peer.GetItem('key', category)];
            peer.ClearL1();
            await redis.SetItem('key', 'new', category);
            const after = [peer.GetItem('key', category), peer.GetItem('key', category)];
            expect(await Promise.all(before)).toEqual([null, null]);
            expect(await Promise.all(after)).toEqual(['new', 'new']);
            expect(get).toHaveBeenCalledTimes(2);
            peer.Dispose();
        });

        it('releases followers on disposal without promoting the outstanding reply', async () => {
            const redis = new RedisLocalStorageProvider({ keyPrefix: 'test' });
            const peer = new TwoTierCacheStorageProvider(redis);
            const category = 'RunQueryCache';
            let release!: () => void;
            const get = vi.spyOn(redis.Client, 'eval').mockReturnValueOnce(new Promise(resolve => {
                release = () => resolve(['s', '"obsolete"', -1]);
            }));
            const owner = peer.GetItem('key', category);
            const follower = peer.GetItems(['key'], category);
            peer.Dispose();
            expect((await follower).get('key')).toBeNull();
            release();
            expect(await owner).toBeNull();
            expect(get).toHaveBeenCalledTimes(1);
            expect(peer.L1EntryCount).toBe(0);
        });

        it('a local overwrite or reconciliation wins over pending promotion', async () => {
            const redis = new RedisLocalStorageProvider({ keyPrefix: 'test' });
            const peer = new TwoTierCacheStorageProvider(redis);
            const slot = { results: [{ ID: 1 }], maxUpdatedAt: '2026-01-01T00:00:00Z' };
            await redis.SetItem('view', slot, 'RunViewCache');
            const pending = peer.GetItem('view', 'RunViewCache');
            const newer = { ...slot, results: [{ ID: 2 }] };
            await peer.SetItem('view', newer, 'RunViewCache');
            expect(await pending).toBe(newer);
            expect(await peer.GetItem('view', 'RunViewCache')).toBe(newer);

            peer.ClearL1();
            const batch = peer.GetItems(['view'], 'RunViewCache');
            peer.ClearL1();
            expect((await batch).get('view')).toBeNull();
            expect(peer.L1EntryCount).toBe(0);
            peer.Dispose();
        });

        it.each(['ClearCategory', 'ClearCategoryChecked'] as const)(
            '%s discards rows promoted while Redis scans the category', async method => {
                const redis = new RedisLocalStorageProvider({ keyPrefix: 'test' });
                const peer = new TwoTierCacheStorageProvider(redis);
                const slot = { results: [{ ID: 1 }] };
                await peer.SetItem('view', slot, 'RunViewCache');
                await peer.SetItem('query', slot, 'RunQueryCache');
                const clear = peer[method]('RunViewCache');
                // GET captures its snapshot while the first SCAN is outstanding.
                await peer.GetItem('view', 'RunViewCache');
                expect(await clear).toEqual(method === 'ClearCategory' ? undefined : { Ok: true });
                expect(await redis.GetItem('view', 'RunViewCache')).toBeNull();
                expect(await peer.GetItem('view', 'RunViewCache')).toBeNull();
                expect(await peer.GetItem('query', 'RunQueryCache')).toBe(slot);
                peer.Dispose();
            }
        );

        it('a partial clear cancels outstanding reads and rechecks writes that raced the delete', async () => {
            const redis = new RedisLocalStorageProvider({ keyPrefix: 'test' });
            const peer = new TwoTierCacheStorageProvider(redis);
            const original = { results: [{ ID: 1 }] };
            const newer = { results: [{ ID: 2 }] };
            const category = 'RunViewCache';
            let finishClear!: () => void;
            const pause = new Promise<void>(resolve => { finishClear = resolve; });
            const outcome = { Ok: false, Error: 'partial delete' };
            vi.spyOn(redis, 'ClearCategoryChecked').mockImplementationOnce(async () => {
                await pause;
                await redis.Remove('deleted', category);
                return outcome;
            });
            let finishRead!: () => void;
            vi.spyOn(redis, 'GetItems').mockReturnValueOnce(new Promise(resolve => {
                finishRead = () => resolve(new Map([['pending', original]]));
            }));

            const clear = peer.ClearCategoryChecked(category);
            const pending = peer.GetItems(['pending'], category);
            await peer.SetItem('deleted', original, category);
            await peer.SetItem('survived', newer, category);
            finishClear();
            expect(await clear).toEqual(outcome);
            finishRead();
            expect((await pending).get('pending')).toBeNull();
            expect(await peer.GetItem('deleted', category)).toBeNull();
            expect(await peer.GetItem('survived', category)).toEqual(newer);
            peer.Dispose();
        });

        it('orders a single-key removal before a concurrent read without discarding a later write', async () => {
            const redis = new RedisLocalStorageProvider({ keyPrefix: 'test' });
            const peer = new TwoTierCacheStorageProvider(redis);
            const category = 'RunViewCache';
            await peer.SetItem('view', { results: [{ ID: 1 }] }, category);
            const remove = peer.Remove('view', category);
            const read = peer.GetItem('view', category);
            await remove;
            expect(await read).toBeNull();
            const newer = { results: [{ ID: 2 }] };
            await Promise.all([peer.Remove('view', category), peer.SetItem('view', newer, category)]);
            expect(await peer.GetItem('view', category)).toBe(newer);
            peer.Dispose();
        });

        it('expires local writes at the same per-key, category or default deadline as Redis', async () => {
            const redis = new RedisLocalStorageProvider({
                keyPrefix: 'test', defaultTTLSeconds: 2, categoryTTLSeconds: { RunQueryCache: 1 },
            });
            const peer = new TwoTierCacheStorageProvider(redis);
            const now = vi.spyOn(Date, 'now').mockReturnValue(10_000);
            await peer.SetItem('default', 1, 'RunViewCache');
            await peer.SetItem('category', 2, 'RunQueryCache');
            await peer.SetItem('explicit', 3, 'RunQueryCache', { TTLSeconds: 3 });
            await peer.SetItem('persistent', 4, 'RunQueryCache', 0);
            now.mockReturnValue(11_000);
            expect(peer.HasL1Key('category', 'RunQueryCache')).toBe(false);
            expect(peer.HasL1Key('default', 'RunViewCache')).toBe(true);
            now.mockReturnValue(12_000);
            expect(peer.HasL1Key('default', 'RunViewCache')).toBe(false);
            expect(peer.HasL1Key('explicit', 'RunQueryCache')).toBe(true);
            now.mockReturnValue(13_000);
            expect(peer.HasL1Key('explicit', 'RunQueryCache')).toBe(false);
            expect(peer.HasL1Key('persistent', 'RunQueryCache')).toBe(true);
            peer.Dispose();
        });

        it.each(['RunQueryCache', 'RunViewCache'])('honors remaining Redis TTL after promotion of %s', async category => {
            const redis = new RedisLocalStorageProvider({ keyPrefix: 'test', useHashForRunViewSlots: true });
            const peer = new TwoTierCacheStorageProvider(redis);
            const slot = { results: [{ ID: 1 }], maxUpdatedAt: '' };
            const now = vi.spyOn(Date, 'now').mockReturnValue(10_000);
            await redis.SetItem('single', slot, category, 1);
            await redis.SetItem('batch', slot, category, 1);
            const first = peer.GetItem('single', category);
            const batch = peer.GetItems(['batch'], category);
            now.mockReturnValue(10_450);
            expect(await first).toEqual(slot);
            expect((await batch).get('batch')).toEqual(slot);
            expect(peer.L1EntryCount).toBe(2);
            await redis.Remove('single', category);
            await redis.Remove('batch', category);
            now.mockReturnValue(11_000);
            expect(await peer.GetItem('single', category)).toBeNull();
            expect((await peer.GetItems(['batch'], category)).get('batch')).toBeNull();
            expect(peer.CurrentL1Bytes).toBe(0);
            peer.Dispose();
        });

        it.each([false, true])('reads mixed storage with one command per distinct key (cluster=$0)', async cluster => {
            const redis = new RedisLocalStorageProvider({ keyPrefix: 'test', useHashForRunViewSlots: true });
            const peer = new TwoTierCacheStorageProvider(redis);
            const hash = { results: [{ ID: 1 }], maxUpdatedAt: '' };
            const legacy = { results: [{ Key: 2 }], maxUpdatedAt: '' };
            await redis.SetItem('hash', hash, 'RunViewCache', 0);
            await redis.SetItem('legacy', legacy, 'RunViewCache', 0);
            mockState.store.set('test:RunViewCache:corrupt', '{');
            redis.Client.isCluster = cluster;
            const exec = vi.spyOn(redis.Client, 'eval').mockRejectedValueOnce(new Error('per-key failure'));
            const pipeline = vi.spyOn(redis.Client, 'pipeline');
            pipeline.mockClear();
            const result = await peer.GetItems(['failed', 'hash', 'legacy', 'missing', 'corrupt', 'hash'], 'RunViewCache');
            expect(result).toEqual(new Map([
                ['failed', null], ['hash', hash], ['legacy', legacy], ['missing', null], ['corrupt', null],
            ]));
            expect(pipeline).toHaveBeenCalledTimes(cluster ? 0 : 1);
            expect(exec).toHaveBeenCalledTimes(5);
            expect(exec.mock.calls.every(([, count]) => count === 1)).toBe(true);
            expect(await peer.GetItem('hash', 'RunViewCache')).toBe(result.get('hash'));
            expect(exec).toHaveBeenCalledTimes(5);
            peer.Dispose();
        });

        it.each([
            ['NOSCRIPT script cache was flushed', 4],
            ['NOPERM evalsha', 2],
            ['ERR unknown command evalsha', 2],
        ] as const)('retries only the affected key and honors the original TTL after %s', async (message, expectedDigests) => {
            const redis = new RedisLocalStorageProvider({ keyPrefix: 'test', enableLogging: false });
            const peer = new TwoTierCacheStorageProvider(redis);
            const category = 'RunQueryCache';
            const keys = ['first', 'second', 'last'];
            const now = vi.spyOn(Date, 'now').mockReturnValue(10_000);
            for (const key of keys) await redis.SetItem(key, key, category, 1);
            mockState.digestFailures.set('test:RunQueryCache:second', new Error(message));
            const exec = vi.spyOn(redis.Client, 'eval');
            const pending = peer.GetItems(keys, category);
            now.mockReturnValue(10_400);
            const expected = new Map(keys.map(key => [key, key]));
            expect(await pending).toEqual(expected);
            expect(exec.mock.calls.map(call => call[2])).toEqual([
                'test:RunQueryCache:first', 'test:RunQueryCache:last', 'test:RunQueryCache:second',
            ]);
            const digest = createHash('sha1').update(exec.mock.calls[0][0]).digest('hex');
            expect(mockState.digests).toEqual([digest, digest]);
            expect(peer.L1EntryCount).toBe(3);
            now.mockReturnValue(11_000);
            expect(peer.HasL1Key('second', category)).toBe(false);
            mockState.digestFailures.clear();
            expect(await peer.GetItems(keys, category)).toEqual(expected);
            expect(mockState.digests).toHaveLength(expectedDigests);
            peer.Dispose();
        });

        it.each([1, 2])('checks expiry at delivery when freezing slot %i crosses a lease', async pivot => {
            const redis = new RedisLocalStorageProvider({ keyPrefix: 'test' });
            const peer = new TwoTierCacheStorageProvider(redis);
            const category = 'RunQueryCache';
            const now = vi.spyOn(Date, 'now').mockReturnValue(10_000);
            await redis.SetItem('first', { row: 1 }, category, 1);
            await redis.SetItem('second', { row: 2 }, category, 3);
            const freeze = LocalCacheManager.FreezeSharedCachePayload;
            let count = 0;
            const spy = vi.spyOn(LocalCacheManager, 'FreezeSharedCachePayload').mockImplementation(value => {
                if (++count === pivot) now.mockReturnValue(11_000);
                return freeze(value);
            });
            try {
                const values = pivot === 1
                    ? [await peer.GetItem('first', category)]
                    : [...(await peer.GetItems(['first', 'second'], category)).values()];
                expect(values).toEqual(pivot === 1 ? [null] : [null, { row: 2 }]);
                expect(peer.HasL1Key('first', category)).toBe(false);
            } finally {
                spy.mockRestore();
                now.mockRestore();
                peer.Dispose();
            }
        });

        it('does not publish a partial batch or retry a script miss after timeout', async () => {
            const redis = new RedisLocalStorageProvider({ keyPrefix: 'test', readTimeoutMs: 75, enableLogging: false });
            const peer = new TwoTierCacheStorageProvider(redis);
            const category = 'RunQueryCache';
            mockState.digestFailures.set('test:RunQueryCache:missing', new Error('NOSCRIPT'));
            vi.useFakeTimers();
            try {
                const exec = vi.spyOn(redis.Client, 'eval')
                    .mockResolvedValueOnce(['s', '"early"', -1])
                    .mockImplementationOnce(() => new Promise(resolve =>
                        setTimeout(() => resolve(['s', '"late"', -1]), 100)));
                const pending = peer.GetItems(['early', 'late', 'missing'], category);
                await vi.advanceTimersByTimeAsync(75);
                expect(await pending).toEqual(new Map([['early', null], ['late', null], ['missing', null]]));
                await vi.advanceTimersByTimeAsync(25);
                expect(exec).toHaveBeenCalledTimes(2);
                expect(peer.L1EntryCount).toBe(0);
            } finally {
                vi.useRealTimers();
                peer.Dispose();
            }
        });

        it('isolates unrelated script errors and never retries them', async () => {
            const redis = new RedisLocalStorageProvider({ keyPrefix: 'test', enableLogging: false });
            const peer = new TwoTierCacheStorageProvider(redis);
            const category = 'RunQueryCache';
            for (const key of ['first', 'second', 'last']) await redis.SetItem(key, key, category);
            mockState.digestFailures.set('test:RunQueryCache:second', new Error('transient error'));
            const exec = vi.spyOn(redis.Client, 'eval');
            const values = await peer.GetItems(['first', 'second', 'last'], category);
            expect([...values.values()]).toEqual(['first', null, 'last']);
            expect(exec).toHaveBeenCalledTimes(2);
            expect(peer.L1EntryCount).toBe(2);
            peer.Dispose();
        });

        it('does not grant an L1 lifetime when a restricted Redis account cannot execute the script', async () => {
            const redis = new RedisLocalStorageProvider({ keyPrefix: 'test', enableLogging: false, useHashForRunViewSlots: true });
            const peer = new TwoTierCacheStorageProvider(redis);
            const slot = { results: [{ ID: 1 }], maxUpdatedAt: '' };
            await redis.SetItem('hash', slot, 'RunViewCache');
            await redis.SetItem('legacy', 'text', 'RunViewCache');
            const exec = vi.spyOn(redis.Client, 'eval').mockRejectedValueOnce(new Error('NOPERM eval'));
            expect(await peer.GetItem('hash', 'RunViewCache')).toBeNull();
            const result = await peer.GetItems(['hash', 'legacy'], 'RunViewCache');
            expect(result.get('hash')).toEqual(slot);
            expect(result.get('legacy')).toBe('text');
            expect(peer.L1EntryCount).toBe(0);
            expect(exec).toHaveBeenCalledTimes(1);
            peer.Dispose();
        });

        it('discards late replies at the configured timeout and never promotes an elapsed lease', async () => {
            const redis = new RedisLocalStorageProvider({ keyPrefix: 'test', readTimeoutMs: 75, enableLogging: false });
            const peer = new TwoTierCacheStorageProvider(redis);
            vi.useFakeTimers();
            try {
                const late = (ms: number) => new Promise<[string, string, number]>(resolve =>
                    setTimeout(() => resolve(['s', '"old"', 50]), ms));
                vi.spyOn(redis.Client, 'eval').mockImplementation(() => late(100));
                const single = peer.GetItem('one', 'RunQueryCache');
                const many = peer.GetItems(['two', 'three'], 'RunQueryCache');
                await vi.advanceTimersByTimeAsync(75);
                expect(await single).toBeNull();
                expect(await many).toEqual(new Map([['two', null], ['three', null]]));
                await vi.advanceTimersByTimeAsync(25);
                vi.mocked(redis.Client.eval).mockImplementationOnce(() => late(60));
                const expired = peer.GetItem('one', 'RunQueryCache');
                await vi.advanceTimersByTimeAsync(60);
                expect(await expired).toBeNull();
                expect(peer.L1EntryCount).toBe(0);
            } finally {
                vi.useRealTimers();
                peer.Dispose();
            }
        });

        it('serves warm L1 hits with frozen references in 0 Redis reads', async () => {
            const redis = new RedisLocalStorageProvider({
                keyPrefix: 'test',
                useHashForRunViewSlots: true,
            });
            const twoTier = new TwoTierCacheStorageProvider(redis);

            expect(twoTier.SharesReferences).toBe(true);
            expect(twoTier.SupportsCrossProcessPersistence).toBe(true);
            expect(twoTier.SharedAcrossProcesses).toBe(true);
            expect(twoTier.RedisProvider).toBe(redis);

            const initialData = {
                results: [{ ID: 'u1', Name: 'Alice' }],
                maxUpdatedAt: '2026-11-10T10:00:00Z',
            };

            await twoTier.SetItem('view1', initialData, 'RunViewCache');
            expect(twoTier.HasL1Key('view1', 'RunViewCache')).toBe(true);

            // Spying on Redis GetItem
            const redisGetSpy = vi.spyOn(redis, 'GetItem');

            const read1 = await twoTier.GetItem<{ results: Array<{ ID: string; Name: string }> }>('view1', 'RunViewCache');
            expect(read1).not.toBeNull();
            expect(read1!.results[0].Name).toBe('Alice');
            expect(redisGetSpy).not.toHaveBeenCalled(); // 0 Redis reads!

            // Mutating in strict mode throws TypeError because it is deep-frozen
            expect(() => {
                (read1!.results[0] as Record<string, unknown>).Name = 'Hacked';
            }).toThrow(TypeError);

            twoTier.Dispose();
        });

        it('evicts oldest accessed slot under byte-bounded LRU budget', async () => {
            const redis = new RedisLocalStorageProvider({ keyPrefix: 'test' });
            // Set 1,600 byte budget for L1 (each slot is ~750 bytes, so exactly 2 slots fit)
            const config: TwoTierCacheConfig = {
                MaxL1Bytes: 1600,
            };
            const twoTier = new TwoTierCacheStorageProvider(redis, config);

            const rowA = { results: Array.from({ length: 4 }, (_, i) => ({ ID: `a${i}`, Data: 'Some data payload string' })) };
            const rowB = { results: Array.from({ length: 4 }, (_, i) => ({ ID: `b${i}`, Data: 'Some data payload string' })) };
            const rowC = { results: Array.from({ length: 4 }, (_, i) => ({ ID: `c${i}`, Data: 'Some data payload string' })) };

            await twoTier.SetItem('slotA', rowA, 'RunViewCache');
            await twoTier.SetItem('slotB', rowB, 'RunViewCache');

            // Access slotA, making slotB the least-recently used
            await twoTier.GetItem('slotA', 'RunViewCache');

            // Store slotC: should evict slotB to stay within budget while preserving slotA
            await twoTier.SetItem('slotC', rowC, 'RunViewCache');

            expect(twoTier.HasL1Key('slotA', 'RunViewCache')).toBe(true);
            expect(twoTier.HasL1Key('slotB', 'RunViewCache')).toBe(false);
            expect(twoTier.HasL1Key('slotC', 'RunViewCache')).toBe(true);

            twoTier.Dispose();
        });

        it('local ApplyRunViewRowDelta updates L1 and falls back to SetItem when L2 Redis slot is cold', async () => {
            const redis = new RedisLocalStorageProvider({
                keyPrefix: 'test',
                useHashForRunViewSlots: true,
            });
            const twoTier = new TwoTierCacheStorageProvider(redis);

            const delta: CacheRowDeltaPayload = {
                deletedPrimaryKeys: [],
                upsertedRows: [{ ID: 'u1', Name: 'Alice' }],
                primaryKeyFields: ['ID'],
                maxUpdatedAt: '2026-11-10T12:00:00Z',
                rowCount: 1,
                totalRowCount: 1,
            };

            const updatedEnvelope = {
                results: [{ ID: 'u1', Name: 'Alice' }],
                maxUpdatedAt: '2026-11-10T12:00:00Z',
                totalRowCount: 1,
            };

            // Redis slot does not exist yet (cold). TwoTier should fall back to SetItem on Redis
            const redisSetItemSpy = vi.spyOn(redis, 'SetItem');

            const applied = await twoTier.ApplyRunViewRowDelta('view-cold', JSON.stringify(delta), updatedEnvelope);
            expect(applied).toBe(true);

            // Stored in L1
            expect(twoTier.HasL1Key('view-cold', 'RunViewCache')).toBe(true);
            // Fallback SetItem was called
            expect(redisSetItemSpy).toHaveBeenCalled();

            twoTier.Dispose();
        });

        it('patches L1 in place via Copy-on-Write on inbound peer row_delta events', async () => {
            const redis = new RedisLocalStorageProvider({ keyPrefix: 'test' });
            const twoTier = new TwoTierCacheStorageProvider(redis);

            const initial = {
                results: [
                    { ID: '1', Name: 'Alice' },
                    { ID: '2', Name: 'Bob' },
                ],
                maxUpdatedAt: '2026-11-10T10:00:00Z',
                totalRowCount: 2,
                schemaHash: 'hash-1',
            };

            await twoTier.SetItem('view-sync', initial, 'RunViewCache');

            // Simulate peer publishing row_delta: update Alice, insert Charlie, delete Bob
            const delta: CacheRowDeltaPayload = {
                deletedPrimaryKeys: [{ ID: '2' }],
                upsertedRows: [
                    { ID: '1', Name: 'Alice-Updated' },
                    { ID: '3', Name: 'Charlie' },
                ],
                primaryKeyFields: ['ID'],
                maxUpdatedAt: '2026-11-10T10:05:00Z',
                rowCount: 2,
                totalRowCount: 2,
                schemaHash: 'hash-1',
            };

            const peerEvent: CacheChangedEvent = {
                CacheKey: 'view-sync',
                Category: 'RunViewCache',
                Action: 'row_delta',
                Timestamp: Date.now(),
                SourceServerId: 'peer-uuid',
                Data: JSON.stringify(delta),
            };

            // Trigger event listener on redis provider
            const listeners = (redis as unknown as { _eventEmitter: EventEmitter })._eventEmitter;
            listeners.emit('cacheChanged', peerEvent);

            // Read from L1: should have Alice-Updated and Charlie, and Bob removed
            const updated = await twoTier.GetItem<{ results: Array<{ ID: string; Name: string }> }>('view-sync', 'RunViewCache');
            expect(updated).not.toBeNull();
            expect(updated!.results).not.toBe(initial.results);
            expect(initial.results[0].Name).toBe('Alice');
            expect(LocalCacheManager.IsFullyFrozenResultArray(updated!.results)).toBe(true);
            expect(updated!.results.every(Object.isFrozen)).toBe(true);
            expect(updated!.results.length).toBe(2);
            expect(updated!.results.find(r => r.ID === '1')?.Name).toBe('Alice-Updated');
            expect(updated!.results.find(r => r.ID === '3')?.Name).toBe('Charlie');
            expect(updated!.results.find(r => r.ID === '2')).toBeUndefined();

            twoTier.Dispose();
        });

        it('evicts L1 cleanly on rowCount drift or schemaHash mismatch from peer delta', async () => {
            const redis = new RedisLocalStorageProvider({ keyPrefix: 'test' });
            const twoTier = new TwoTierCacheStorageProvider(redis);

            const initial = {
                results: [{ ID: '1', Name: 'Alice' }],
                maxUpdatedAt: '2026-11-10T10:00:00Z',
                totalRowCount: 1,
                schemaHash: 'hash-v1',
            };

            await twoTier.SetItem('slot-drift', initial, 'RunViewCache');
            expect(twoTier.HasL1Key('slot-drift', 'RunViewCache')).toBe(true);

            // Peer delta with conflicting schemaHash
            const schemaMismatchDelta: CacheRowDeltaPayload = {
                deletedPrimaryKeys: [],
                upsertedRows: [{ ID: '1', Name: 'Alice New' }],
                primaryKeyFields: ['ID'],
                maxUpdatedAt: '2026-11-10T10:01:00Z',
                rowCount: 1,
                totalRowCount: 1,
                schemaHash: 'hash-v2-DIFFERENT',
            };

            const listeners = (redis as unknown as { _eventEmitter: EventEmitter })._eventEmitter;
            listeners.emit('cacheChanged', {
                CacheKey: 'slot-drift',
                Category: 'RunViewCache',
                Action: 'row_delta',
                Timestamp: Date.now(),
                SourceServerId: 'peer-uuid',
                Data: JSON.stringify(schemaMismatchDelta),
            });

            // Evicted from L1!
            expect(twoTier.HasL1Key('slot-drift', 'RunViewCache')).toBe(false);

            // Re-populate and test rowCount drift
            await twoTier.SetItem('slot-drift', initial, 'RunViewCache');
            expect(twoTier.HasL1Key('slot-drift', 'RunViewCache')).toBe(true);

            // Peer claims postRowCount is 5, but after applying upsert nextResults has only 1 row
            const countDriftDelta: CacheRowDeltaPayload = {
                deletedPrimaryKeys: [],
                upsertedRows: [{ ID: '1', Name: 'Alice' }],
                primaryKeyFields: ['ID'],
                maxUpdatedAt: '2026-11-10T10:01:00Z',
                rowCount: 5, // DRIFT!
                totalRowCount: 5,
                schemaHash: 'hash-v1',
            };

            listeners.emit('cacheChanged', {
                CacheKey: 'slot-drift',
                Category: 'RunViewCache',
                Action: 'row_delta',
                Timestamp: Date.now(),
                SourceServerId: 'peer-uuid',
                Data: JSON.stringify(countDriftDelta),
            });

            // Evicted from L1 due to drift!
            expect(twoTier.HasL1Key('slot-drift', 'RunViewCache')).toBe(false);

            twoTier.Dispose();
        });

        it('clears L1 on category_cleared, removed, and OnReconciliationRequired', async () => {
            const redis = new RedisLocalStorageProvider({ keyPrefix: 'test' });
            const twoTier = new TwoTierCacheStorageProvider(redis);

            await twoTier.SetItem('key1', { results: [1] }, 'RunViewCache');
            await twoTier.SetItem('key2', { results: [2] }, 'DatasetCache');

            expect(twoTier.HasL1Key('key1', 'RunViewCache')).toBe(true);
            expect(twoTier.HasL1Key('key2', 'DatasetCache')).toBe(true);

            const listeners = (redis as unknown as { _eventEmitter: EventEmitter })._eventEmitter;

            // 1. Peer removed key1
            listeners.emit('cacheChanged', {
                CacheKey: 'key1',
                Category: 'RunViewCache',
                Action: 'removed',
                Timestamp: Date.now(),
                SourceServerId: 'peer',
            });
            expect(twoTier.HasL1Key('key1', 'RunViewCache')).toBe(false);
            expect(twoTier.HasL1Key('key2', 'DatasetCache')).toBe(true);

            // 2. Peer category_cleared DatasetCache
            listeners.emit('cacheChanged', {
                CacheKey: 'DatasetCache',
                Category: 'DatasetCache',
                Action: 'category_cleared',
                Timestamp: Date.now(),
                SourceServerId: 'peer',
            });
            expect(twoTier.HasL1Key('key2', 'DatasetCache')).toBe(false);

            // 3. Re-add and trigger reconciliation gap
            await twoTier.SetItem('key3', { results: [3] }, 'RunViewCache');
            expect(twoTier.HasL1Key('key3', 'RunViewCache')).toBe(true);

            listeners.emit('reconciliationRequired');
            // Entire L1 flushed
            expect(twoTier.HasL1Key('key3', 'RunViewCache')).toBe(false);
            expect(twoTier.L1EntryCount).toBe(0);

            twoTier.Dispose();
        });
    });
});
