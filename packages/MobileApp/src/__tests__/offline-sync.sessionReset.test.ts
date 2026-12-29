import { beforeEach, describe, expect, it, vi } from 'vitest';

function deferred<T = void>(): { promise: Promise<T>; resolve: (value: T) => void } {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((r) => {
        resolve = r;
    });
    return { promise, resolve };
}

const mockState = vi.hoisted(() => ({
    currentUserId: 'user-a' as string | undefined,
    providerPresent: true,
    onBeforeSave: null as ((pk: string | null) => Promise<void> | void) | null,
    onBeforeLoad: null as ((pk: string | null) => Promise<void> | void) | null,
    saved: [] as Array<{ pk: string | null; activeUserAtSave: string | undefined; fields: Record<string, unknown> }>,
    loaded: [] as Array<{ pk: string | null; activeUserAtLoad: string | undefined }>,
}));

vi.mock('@memberjunction/core', () => {
    class FakeEntity {
        entityName = '';
        loadedPk: string | null = null;
        LatestResult = { CompleteMessage: 'ok' };
        private fields: Record<string, unknown> = {};

        NewRecord(): boolean {
            return true;
        }
        Set(field: string, value: unknown): void {
            this.fields[field] = value;
        }
        Get(field: string): unknown {
            return this.fields[field];
        }
        async InnerLoad(key: { id: string }): Promise<boolean> {
            this.loadedPk = key.id;
            mockState.loaded.push({
                pk: key.id,
                activeUserAtLoad: mockState.providerPresent ? mockState.currentUserId : undefined,
            });
            if (mockState.onBeforeLoad) {
                await mockState.onBeforeLoad(key.id);
            }
            return true;
        }
        async Save(): Promise<boolean> {
            const activeUserAtSaveStart = mockState.providerPresent ? mockState.currentUserId : undefined;
            if (mockState.onBeforeSave) {
                await mockState.onBeforeSave(this.loadedPk);
            }
            mockState.saved.push({
                pk: this.loadedPk,
                activeUserAtSave: activeUserAtSaveStart,
                fields: { ...this.fields },
            });
            return true;
        }
    }

    class Metadata {
        static get Provider(): { CurrentUser?: { ID?: string } } | undefined {
            if (!mockState.providerPresent) return undefined;
            return mockState.currentUserId ? { CurrentUser: { ID: mockState.currentUserId } } : {};
        }

        async GetEntityObject<T = FakeEntity>(name: string): Promise<T> {
            const entity = new FakeEntity();
            entity.entityName = name;
            return entity as unknown as T;
        }

        EntityByName(_name: string): undefined {
            return undefined;
        }
    }

    const CompositeKey = {
        FromID: (id: string) => ({ id }),
        FromURLSegment: (_entity: unknown, id: string) => ({ id }),
    };

    class BaseEntity {}
    return { Metadata, CompositeKey, BaseEntity };
});

import { Clear, Count, Enqueue, type OfflineMutationInput } from '@/data/offline-queue';
import { CancelReplay, ReplayQueue } from '@/data/offline-sync';

function mutation(overrides: Partial<OfflineMutationInput> = {}): OfflineMutationInput {
    return {
        entityName: 'Items',
        primaryKey: 'item-1',
        changedFields: { Name: 'Updated' },
        op: 'update',
        ...overrides,
    };
}

beforeEach(() => {
    Clear();
    mockState.currentUserId = 'user-a';
    mockState.providerPresent = true;
    mockState.onBeforeSave = null;
    mockState.onBeforeLoad = null;
    mockState.saved = [];
    mockState.loaded = [];
});

describe('offline-sync session reset and account switch handling', () => {
    it('stops draining remaining entries when the queue is cleared and a new user signs in', async () => {
        Enqueue(mutation({ primaryKey: 'item-1', UserID: 'user-a' }));
        Enqueue(mutation({ primaryKey: 'item-2', UserID: 'user-a' }));

        const m1Saving = deferred();
        const releaseM1 = deferred();

        mockState.onBeforeSave = async (pk) => {
            if (pk === 'item-1') {
                m1Saving.resolve();
                await releaseM1.promise;
            }
        };

        const drainPromise = ReplayQueue('user-a');
        await m1Saving.promise;

        // Release m1 so it finishes under user-a, then immediately clear queue and switch to user-b
        // before m2 can be replayed.
        Clear();
        mockState.currentUserId = 'user-b';
        releaseM1.resolve();

        await drainPromise;

        // item-2 must never be loaded or saved under user-b.
        expect(mockState.loaded.map((l) => l.pk)).toEqual(['item-1']);
        expect(mockState.saved.filter((s) => s.pk === 'item-2')).toHaveLength(0);
        expect(mockState.saved.filter((s) => s.activeUserAtSave === 'user-b')).toHaveLength(0);
    });

    it('aborts before Save() if the session changes while loading the target record', async () => {
        Enqueue(mutation({ primaryKey: 'item-1', UserID: 'user-a' }));

        const loadReached = deferred();
        const releaseLoad = deferred();

        mockState.onBeforeLoad = async () => {
            loadReached.resolve();
            await releaseLoad.promise;
        };

        const drainPromise = ReplayQueue('user-a');
        await loadReached.promise;

        // Sign out and switch to user-b while InnerLoad is in flight.
        Clear();
        mockState.currentUserId = 'user-b';
        releaseLoad.resolve();

        const result = await drainPromise;

        expect(result).toEqual({ synced: 0, failed: 0 });
        expect(mockState.saved).toHaveLength(0);
        expect(Count()).toBe(0);
    });

    it('does not coalesce ReplayQueue calls across different sessions after Clear()', async () => {
        Enqueue(mutation({ primaryKey: 'item-a1', UserID: 'user-a' }));
        Enqueue(mutation({ primaryKey: 'item-a2', UserID: 'user-a' }));

        const loadReached = deferred();
        const releaseUserALoad = deferred();

        mockState.onBeforeLoad = async (pk) => {
            if (pk === 'item-a1') {
                loadReached.resolve();
                await releaseUserALoad.promise;
            }
        };

        const userAPass = ReplayQueue('user-a');
        await loadReached.promise;

        // User A signs out and clears queue; User B signs in and queues their own mutation.
        Clear();
        mockState.currentUserId = 'user-b';
        Enqueue(mutation({ primaryKey: 'item-b1', UserID: 'user-b' }));

        // User B triggers ReplayQueue while User A's pass is still unwinding.
        const userBPass = ReplayQueue('user-b');
        const userBResult = await userBPass;

        releaseUserALoad.resolve();
        await userAPass;

        expect(userBResult).toEqual({ synced: 1, failed: 0 });
        expect(mockState.saved).toEqual([
            { pk: 'item-b1', activeUserAtSave: 'user-b', fields: { Name: 'Updated' } },
        ]);
    });

    it('cancels an in-flight pass via CancelReplay() even without clearing the queue', async () => {
        Enqueue(mutation({ primaryKey: 'item-1', UserID: 'user-a' }));
        Enqueue(mutation({ primaryKey: 'item-2', UserID: 'user-a' }));

        const m1Saving = deferred();
        const releaseM1 = deferred();

        mockState.onBeforeSave = async (pk) => {
            if (pk === 'item-1') {
                m1Saving.resolve();
                await releaseM1.promise;
            }
        };

        const drainPromise = ReplayQueue('user-a');
        await m1Saving.promise;

        CancelReplay();
        releaseM1.resolve();
        await drainPromise;

        expect(mockState.loaded.map((l) => l.pk)).toEqual(['item-1']);
        expect(mockState.saved.map((s) => s.pk)).toEqual(['item-1']);
    });
});
