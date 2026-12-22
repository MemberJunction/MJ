import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { UserInfo } from '@memberjunction/core';
import { UserCache } from '../UserCache.js';
import { UserReadOrder } from '../userReadOrder.js';

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';

interface UserRow {
    ID: string;
    Email: string;
    Name: string;
    Type: string;
    IsActive: boolean;
    __mj_UpdatedAt: Date;
}

function deferred<T = void>(): { promise: Promise<T>; resolve: (value: T) => void } {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((r) => {
        resolve = r;
    });
    return { promise, resolve };
}

async function flushMicrotasks(turns = 10): Promise<void> {
    for (let i = 0; i < turns; i++) {
        await Promise.resolve();
    }
}

class ControlledUserDatabase {
    Users = new Map<string, UserRow>();
    FullReadGates: Array<Promise<void>> = [];
    FullReadStartedCallbacks: Array<() => void> = [];
    FilteredReadGate: Promise<void> | null = null;
    FilteredReadStarted: (() => void) | null = null;
    FullReadCount = 0;
    private clock = Date.UTC(2026, 11, 1);

    PutUser(id: string, email: string): void {
        this.clock += 60_000;
        this.Users.set(id.toLowerCase(), {
            ID: id,
            Email: email,
            Name: email,
            Type: 'User',
            IsActive: true,
            __mj_UpdatedAt: new Date(this.clock),
        });
    }

    DeleteUser(id: string): void {
        this.Users.delete(id.toLowerCase());
    }

    async Execute(sql: string): Promise<Array<Record<string, unknown>>> {
        if (sql.includes('UNION ALL')) {
            const rows = [...this.Users.values()];
            const newest = rows.reduce<Date | null>(
                (max, row) => (max === null || row.__mj_UpdatedAt > max ? row.__mj_UpdatedAt : max),
                null,
            );
            return [
                { Scope: 'users', RowCount: rows.length, MaxUpdatedAt: newest },
                { Scope: 'roles', RowCount: 0, MaxUpdatedAt: null },
                { Scope: 'roledefs', RowCount: 0, MaxUpdatedAt: null },
            ];
        }
        if (sql.includes('vwUserRoles')) {
            return [];
        }
        if (!sql.includes(' WHERE ')) {
            this.FullReadCount += 1;
            const snapshot = [...this.Users.values()].map((u) => ({ ...u }));
            const onStart = this.FullReadStartedCallbacks.shift();
            onStart?.();
            const gate = this.FullReadGates.shift();
            if (gate) {
                await gate;
            }
            return snapshot;
        }
        if (this.FilteredReadGate) {
            const gate = this.FilteredReadGate;
            this.FilteredReadGate = null;
            this.FilteredReadStarted?.();
            this.FilteredReadStarted = null;
            await gate;
        }
        const quoted = [...sql.matchAll(/'([^']*)'/g)].map((m) => m[1].toLowerCase());
        return [...this.Users.values()]
            .filter((u) => quoted.includes(u.ID.toLowerCase()))
            .map((u) => ({ ...u }));
    }
}

type RefreshProvider = Parameters<UserCache['Refresh']>[0];

function makeProvider(db: ControlledUserDatabase): RefreshProvider {
    return {
        MJCoreSchemaName: '__mj',
        Entities: [],
        TransactionDepth: 0,
        EntityByName: () => undefined,
        QuoteIdentifier: (name: string) => `[${name}]`,
        QuoteSchemaAndView: (schema: string, view: string) => `[${schema}].[${view}]`,
        ExecuteSQL: (sql: string) => db.Execute(sql),
    } as unknown as RefreshProvider;
}

describe('UserCache concurrent full reload and per-user tombstone ordering', () => {
    const cache = UserCache.Instance;

    beforeEach(() => {
        cache.Dispose();
        cache.SetUsers([]);
    });

    afterEach(() => {
        cache.Dispose();
        cache.SetUsers([]);
    });

    it('does not re-add a deleted uncached user when RefreshUsers overlaps a trailing full reload', async () => {
        const db = new ControlledUserDatabase();
        db.PutUser(USER_A, 'user-a@example.com');
        const provider = makeProvider(db);

        // Initial load caches only user-a.
        await cache.Refresh(provider);
        expect(cache.UserByID(USER_A)).toBeDefined();
        expect(cache.UserByID(USER_B)).toBeUndefined();

        const firstFullGate = deferred();
        const firstFullStarted = deferred();
        const trailingFullGate = deferred();
        const trailingFullStarted = deferred();
        const filteredGate = deferred();

        db.FullReadGates.push(firstFullGate.promise, trailingFullGate.promise);
        db.FullReadStartedCallbacks.push(
            () => firstFullStarted.resolve(),
            () => trailingFullStarted.resolve(),
        );
        db.FilteredReadGate = filteredGate.promise;

        // Start full reload 1 while DB only has user-a, so full reload 1 swaps in [user-a].
        const fullReload1 = cache.RefreshNow();
        await firstFullStarted.promise;

        // Add user-b to DB after full reload 1 took its snapshot; user-b stays absent from _users.
        db.PutUser(USER_B, 'user-b@example.com');

        // Queue a trailing full reload and a per-user RefreshUsers([USER_B]) while full reload 1 is in flight.
        const trailingFullReload = cache.RefreshUsers([]);
        const perUserReload = cache.RefreshUsers([USER_B]);

        // Release full reload 1: it installs [user-a] and triggers the trailing full reload,
        // which takes a snapshot containing [user-a, user-b] while _users still holds only [user-a].
        firstFullGate.resolve();
        await fullReload1;
        await trailingFullStarted.promise;

        // Delete user-b in the database while the trailing full reload is held, then let the
        // per-user reload complete its filtered read (returning [] and recording a tombstone).
        db.DeleteUser(USER_B);
        filteredGate.resolve();
        await flushMicrotasks(20);

        // Release the trailing full reload and wait for all pending reloads to finish.
        trailingFullGate.resolve();
        await Promise.all([trailingFullReload, perUserReload]);

        // user-b was deleted in the database and must not appear in the cache.
        expect(cache.UserByID(USER_B)).toBeUndefined();
        expect(cache.Users.map((u: UserInfo) => u.ID.toLowerCase())).toEqual([USER_A]);
    });

    it('reconciles a full reload against a newer tombstone for a user absent before the reload', async () => {
        const db = new ControlledUserDatabase();
        db.PutUser(USER_A, 'user-a@example.com');
        const provider = makeProvider(db);

        // Initial load caches only user-a.
        await cache.Refresh(provider);
        // Add user-b to DB without caching it locally.
        db.PutUser(USER_B, 'user-b@example.com');

        const fullGate = deferred();
        const fullStarted = deferred();
        const filteredGate = deferred();
        db.FullReadGates.push(fullGate.promise);
        db.FullReadStartedCallbacks.push(() => fullStarted.resolve());
        db.FilteredReadGate = filteredGate.promise;

        // Start RefreshUsers([USER_B]) and RefreshNow() on the same turn while _refreshInFlight is null.
        const perUserReload = cache.RefreshUsers([USER_B]);
        const fullReload = cache.RefreshNow();

        // Wait until the full reload has snapped [user-a, user-b] (if it overlapped ahead of RefreshUsers),
        // OR release filteredGate after deleting user-b.
        const raceResult = await Promise.race([
            fullStarted.promise.then(() => 'full-started-first' as const),
            flushMicrotasks(15).then(() => 'per-user-blocked-full' as const),
        ]);

        // Delete user-b from DB and release the filtered read.
        db.DeleteUser(USER_B);
        filteredGate.resolve();
        await flushMicrotasks(20);

        if (raceResult === 'per-user-blocked-full') {
            await fullStarted.promise;
        }
        fullGate.resolve();
        await Promise.all([perUserReload, fullReload]);

        expect(cache.UserByID(USER_B)).toBeUndefined();
        expect(cache.Users.map((u: UserInfo) => u.ID.toLowerCase())).toEqual([USER_A]);
    });

    it('reports normalized IDs claimed after a given read sequence via UserReadOrder.IDsClaimedAfter', () => {
        const order = new UserReadOrder();
        const seq1 = order.BeginRead();
        const seq2 = order.BeginRead();
        const seq3 = order.BeginRead();

        expect(order.Claim(USER_A.toUpperCase(), seq1)).toBe(true);
        expect(order.Claim(USER_B.toUpperCase(), seq3)).toBe(true);

        expect(order.IDsClaimedAfter(seq1)).toEqual([USER_B]);
        expect(order.IDsClaimedAfter(seq2)).toEqual([USER_B]);
        expect(order.IDsClaimedAfter(seq3)).toEqual([]);
    });
});
