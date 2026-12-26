/**
 * @fileoverview Unit tests for AuthServerDiscovery cache invalidation ordering and generation tracking
 * under concurrent GetMetadata and InvalidateCache calls.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { UserInfo } from '@memberjunction/core';
import type { AuthServerMetadata } from '../oauth/types.js';

interface Deferred<T> {
    promise: Promise<T>;
    resolve: (value: T) => void;
    reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

interface MetadataCacheRow {
    ID: string;
    IssuerURL: string;
    MetadataJSON: string;
    CachedAt: Date;
    ExpiresAt: Date;
}

const { harness } = vi.hoisted(() => ({
    harness: {
        rows: new Map<string, MetadataCacheRow>(),
        nextId: 1,
        onLoadDb: null as null | (() => Promise<void>),
        onSaveDb: null as null | (() => Promise<void>),
        onDeleteDb: null as null | (() => Promise<void>),
        dbReadCount: 0,
        dbSaveCount: 0,
        dbDeleteCount: 0,
    },
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();

    function extractIssuer(extraFilter?: string): string | null {
        const match = extraFilter?.match(/IssuerURL='([^']+)'/);
        return match ? match[1] : null;
    }

    class FakeRunView {
        static FromMetadataProvider() {
            return new FakeRunView();
        }

        async RunView(params: { EntityName: string; ExtraFilter?: string; Fields?: string[] }) {
            const issuer = extractIssuer(params.ExtraFilter);
            const row = issuer ? harness.rows.get(issuer) : undefined;
            const snapshot = row ? { ...row } : undefined;
            const isFullRead = params.Fields?.includes('MetadataJSON');
            if (isFullRead) {
                harness.dbReadCount++;
                if (harness.onLoadDb) {
                    await harness.onLoadDb();
                }
            }
            return {
                Success: true,
                Results: snapshot ? [snapshot] : [],
            };
        }
    }

    class FakeEntity {
        private data: Record<string, unknown> = {};
        private loadedId: string | null = null;

        NewRecord() {
            this.loadedId = null;
            this.data = {};
        }

        async InnerLoad(key: { KeyValuePairs: Array<{ Value: string }> }) {
            const id = key.KeyValuePairs[0]?.Value;
            for (const row of harness.rows.values()) {
                if (row.ID === id) {
                    this.loadedId = row.ID;
                    this.data = { ...row };
                    return true;
                }
            }
            return false;
        }

        Set(field: string, value: unknown) {
            this.data[field] = value;
        }

        async Save() {
            if (harness.onSaveDb) {
                await harness.onSaveDb();
            }
            harness.dbSaveCount++;
            const issuer = String(this.data['IssuerURL']);
            const id = this.loadedId ?? `meta-${harness.nextId++}`;
            harness.rows.set(issuer, {
                ID: id,
                IssuerURL: issuer,
                MetadataJSON: String(this.data['MetadataJSON']),
                CachedAt: this.data['CachedAt'] as Date,
                ExpiresAt: this.data['ExpiresAt'] as Date,
            });
            return true;
        }

        async Delete() {
            if (harness.onDeleteDb) {
                await harness.onDeleteDb();
            }
            harness.dbDeleteCount++;
            for (const [issuer, row] of harness.rows.entries()) {
                if (row.ID === this.loadedId) {
                    harness.rows.delete(issuer);
                    break;
                }
            }
            return true;
        }
    }

    class FakeMetadata {
        async GetEntityObject() {
            return new FakeEntity();
        }
    }

    return {
        ...actual,
        Metadata: FakeMetadata,
        RunView: FakeRunView,
        LogStatus: () => undefined,
        LogError: () => undefined,
    };
});

import { AuthServerDiscovery } from '../oauth/AuthServerDiscovery.js';

const ISSUER = 'https://auth.example.com';
const USER_A = { ID: 'user-a' } as UserInfo;

function makeMetadata(version: string): AuthServerMetadata {
    return {
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/authorize-${version}`,
        token_endpoint: `${ISSUER}/token-${version}`,
        response_types_supported: ['code'],
    };
}

function seedDbMetadata(metadata: AuthServerMetadata): void {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    harness.rows.set(ISSUER, {
        ID: `meta-${harness.nextId++}`,
        IssuerURL: ISSUER,
        MetadataJSON: JSON.stringify(metadata),
        CachedAt: now,
        ExpiresAt: expiresAt,
    });
}

describe('AuthServerDiscovery cache invalidation consistency', () => {
    const originalFetch = globalThis.fetch;

    beforeEach(() => {
        harness.rows.clear();
        harness.nextId = 1;
        harness.onLoadDb = null;
        harness.onSaveDb = null;
        harness.onDeleteDb = null;
        harness.dbReadCount = 0;
        harness.dbSaveCount = 0;
        harness.dbDeleteCount = 0;
    });

    afterEach(() => {
        globalThis.fetch = originalFetch;
    });

    it('prevents an in-flight DB read from repopulating memoryCache after InvalidateCache finishes', async () => {
        const v1 = makeMetadata('v1');
        const v2 = makeMetadata('v2');
        seedDbMetadata(v1);

        const loadEnteredDb = createDeferred<void>();
        const releaseLoadDb = createDeferred<void>();
        let blockedOnce = false;
        harness.onLoadDb = async () => {
            if (!blockedOnce) {
                blockedOnce = true;
                loadEnteredDb.resolve();
                await releaseLoadDb.promise;
            }
        };

        globalThis.fetch = vi.fn(async () => {
            return new Response(JSON.stringify(v2), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            });
        }) as typeof fetch;

        const discovery = new AuthServerDiscovery();

        // Start GetMetadata: misses memoryCache, reads v1 row from DB, pauses before returning
        const firstRead = discovery.GetMetadata(ISSUER, USER_A);
        await loadEnteredDb.promise;

        // InvalidateCache deletes the DB row and clears memoryCache while firstRead is paused
        await discovery.InvalidateCache(ISSUER, USER_A);

        // Allow firstRead to finish
        releaseLoadDb.resolve();
        await firstRead;

        // Next GetMetadata must fetch fresh v2 instead of reading stale v1 from memoryCache
        const fresh = await discovery.GetMetadata(ISSUER, USER_A);
        expect(fresh.token_endpoint).toBe(v2.token_endpoint);
    });

    it('prevents a concurrent GetMetadata arriving during DB deletion from pinning stale DB metadata in memoryCache', async () => {
        const v1 = makeMetadata('v1');
        const v2 = makeMetadata('v2');
        seedDbMetadata(v1);

        const deleteStarted = createDeferred<void>();
        const releaseDelete = createDeferred<void>();
        harness.onDeleteDb = async () => {
            deleteStarted.resolve();
            await releaseDelete.promise;
        };

        globalThis.fetch = vi.fn(async () => {
            return new Response(JSON.stringify(v2), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            });
        }) as typeof fetch;

        const discovery = new AuthServerDiscovery();

        // Start InvalidateCache and pause mid-DB-delete
        const invalidatePromise = discovery.InvalidateCache(ISSUER, USER_A);
        await deleteStarted.promise;

        // Concurrent GetMetadata arrives while DB row still exists
        const concurrentRead = discovery.GetMetadata(ISSUER, USER_A);

        // Complete DB delete and InvalidateCache
        releaseDelete.resolve();
        await Promise.all([invalidatePromise, concurrentRead]);

        // Subsequent GetMetadata must observe v2, never stale v1
        const afterInvalidate = await discovery.GetMetadata(ISSUER, USER_A);
        expect(afterInvalidate.token_endpoint).toBe(v2.token_endpoint);
    });

    it('prevents a pre-invalidation network fetch from repopulating DB or memoryCache after InvalidateCache', async () => {
        const v1 = makeMetadata('v1');
        const v2 = makeMetadata('v2');

        const fetchStarted = createDeferred<void>();
        const releaseFetch = createDeferred<void>();
        let callIndex = 0;

        globalThis.fetch = vi.fn(async () => {
            callIndex++;
            if (callIndex === 1) {
                fetchStarted.resolve();
                await releaseFetch.promise;
                return new Response(JSON.stringify(v1), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                });
            }
            return new Response(JSON.stringify(v2), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            });
        }) as typeof fetch;

        const discovery = new AuthServerDiscovery();

        // Start GetMetadata before server rotation; pauses during fetch
        const staleFetch = discovery.GetMetadata(ISSUER, USER_A);
        await fetchStarted.promise;

        // Invalidate while staleFetch is in flight
        await discovery.InvalidateCache(ISSUER, USER_A);

        // Complete staleFetch (returns v1)
        releaseFetch.resolve();
        await staleFetch;

        // Neither DB nor memoryCache should contain v1
        expect(harness.rows.size).toBe(0);

        const fresh = await discovery.GetMetadata(ISSUER, USER_A);
        expect(fresh.token_endpoint).toBe(v2.token_endpoint);
        expect(harness.rows.size).toBe(1);
        expect(JSON.parse(harness.rows.get(ISSUER)!.MetadataJSON).token_endpoint).toBe(v2.token_endpoint);
    });

    it('serves repeated calls from memoryCache under normal operation and refreshes cleanly after InvalidateCache', async () => {
        const v1 = makeMetadata('v1');
        const v2 = makeMetadata('v2');
        let version = v1;
        let fetchCount = 0;

        globalThis.fetch = vi.fn(async () => {
            fetchCount++;
            return new Response(JSON.stringify(version), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            });
        }) as typeof fetch;

        const discovery = new AuthServerDiscovery();

        const first = await discovery.GetMetadata(ISSUER, USER_A);
        const second = await discovery.GetMetadata(ISSUER, USER_A);
        expect(first.token_endpoint).toBe(v1.token_endpoint);
        expect(second.token_endpoint).toBe(v1.token_endpoint);
        expect(fetchCount).toBe(1);
        expect(harness.dbReadCount).toBe(1);

        version = v2;
        await discovery.InvalidateCache(ISSUER, USER_A);

        const third = await discovery.GetMetadata(ISSUER, USER_A);
        const fourth = await discovery.GetMetadata(ISSUER, USER_A);
        expect(third.token_endpoint).toBe(v2.token_endpoint);
        expect(fourth.token_endpoint).toBe(v2.token_endpoint);
        expect(fetchCount).toBe(2);
    });
});
