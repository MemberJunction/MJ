import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type StateSetter<T> = T | ((prev: T) => T);

const hookRuntime = vi.hoisted(() => {
    let cursor = 0;
    let slots: unknown[] = [];
    let pendingEffects: Array<{ index: number; deps?: unknown[]; fn: () => void | (() => void) }> = [];
    let cleanups = new Map<number, () => void>();
    let rerenderRequested = false;

    function depsChanged(prev: unknown[] | undefined, next: unknown[] | undefined): boolean {
        if (!prev || !next || prev.length !== next.length) return true;
        for (let i = 0; i < prev.length; i += 1) {
            if (!Object.is(prev[i], next[i])) return true;
        }
        return false;
    }

    return {
        reset() {
            cursor = 0;
            slots = [];
            pendingEffects = [];
            cleanups = new Map();
            rerenderRequested = false;
        },
        beginRender() {
            cursor = 0;
            pendingEffects = [];
            rerenderRequested = false;
        },
        consumeRerenderFlag(): boolean {
            const flag = rerenderRequested;
            rerenderRequested = false;
            return flag;
        },
        flushEffects() {
            const effects = pendingEffects;
            pendingEffects = [];
            for (const eff of effects) {
                const prevCleanup = cleanups.get(eff.index);
                if (prevCleanup) {
                    prevCleanup();
                    cleanups.delete(eff.index);
                }
                const nextCleanup = eff.fn();
                if (typeof nextCleanup === 'function') {
                    cleanups.set(eff.index, nextCleanup);
                }
            }
        },
        unmount() {
            for (const cleanup of cleanups.values()) {
                cleanup();
            }
            cleanups.clear();
        },
        useState<T>(initial: T | (() => T)): [T, (next: StateSetter<T>) => void] {
            const idx = cursor++;
            if (!(idx in slots)) {
                slots[idx] = typeof initial === 'function' ? (initial as () => T)() : initial;
            }
            const setState = (next: StateSetter<T>) => {
                const prev = slots[idx] as T;
                const value = typeof next === 'function' ? (next as (p: T) => T)(prev) : next;
                if (!Object.is(prev, value)) {
                    slots[idx] = value;
                    rerenderRequested = true;
                }
            };
            return [slots[idx] as T, setState];
        },
        useRef<T>(initial: T): { current: T } {
            const idx = cursor++;
            if (!(idx in slots)) {
                slots[idx] = { current: initial };
            }
            return slots[idx] as { current: T };
        },
        useCallback<T extends (...args: never[]) => unknown>(fn: T, deps?: unknown[]): T {
            const idx = cursor++;
            const prev = slots[idx] as { fn: T; deps?: unknown[] } | undefined;
            if (!prev || depsChanged(prev.deps, deps)) {
                slots[idx] = { fn, deps };
                return fn;
            }
            return prev.fn;
        },
        useEffect(fn: () => void | (() => void), deps?: unknown[]): void {
            const idx = cursor++;
            const prev = slots[idx] as { deps?: unknown[] } | undefined;
            if (!prev || depsChanged(prev.deps, deps)) {
                slots[idx] = { deps };
                pendingEffects.push({ index: idx, deps, fn });
            }
        },
    };
});

const mockLoadEntityRecords = vi.hoisted(() => vi.fn());

vi.mock('react', () => ({
    useState: hookRuntime.useState,
    useRef: hookRuntime.useRef,
    useCallback: hookRuntime.useCallback,
    useEffect: hookRuntime.useEffect,
}));
vi.mock('expo-router', () => ({
    useFocusEffect: () => undefined,
}));
vi.mock('@/providers/mj-provider', () => ({
    useMJ: () => ({ status: 'ready' }),
}));
vi.mock('@/hooks/useEntityChange', () => ({
    useEntityChange: () => undefined,
}));
vi.mock('@/data/services/explorer', () => ({
    LoadEntities: vi.fn(() => []),
    LoadEntityRecords: mockLoadEntityRecords,
    LoadRecordDetail: vi.fn(),
    LoadQueries: vi.fn(() => []),
    runQuery: vi.fn(),
    LoadDashboards: vi.fn(async () => []),
    LoadDashboard: vi.fn(),
    EntityCount: vi.fn(() => 0),
    QueryCount: vi.fn(() => 0),
}));
vi.mock('@/data/services/record-edit', () => ({
    LoadRecordForEdit: vi.fn(),
    SaveRecord: vi.fn(),
}));

import type { EntityRecordsLoad } from '@/data/services/explorer';
import {
    DEFAULT_ENTITY_SEARCH_DEBOUNCE_MS,
    EntityRecordsRequestGuard,
    UseEntityRecords,
} from '@/hooks/useExplorer';

function createDeferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

function makePage(
    entityName: string,
    rowIds: string[],
    opts: { hasMore: boolean; nextStartRow: number; fingerprint: string; totalRowCount: number }
): EntityRecordsLoad {
    return {
        entity: { Name: entityName, DisplayName: entityName } as EntityRecordsLoad['entity'],
        Rows: rowIds.map((id) => ({ id, title: id, subtitle: entityName, raw: { ID: id } })),
        TotalShown: rowIds.length,
        TotalRowCount: opts.totalRowCount,
        HasMore: opts.hasMore,
        NextStartRow: opts.nextStartRow,
        CountFingerprint: opts.fingerprint,
        PaginationMode: 'offset',
    };
}

function renderRecordsHook(initialEntity: string, initialSearch = '') {
    let entity = initialEntity;
    let search = initialSearch;
    let current!: ReturnType<typeof UseEntityRecords>;

    const render = () => {
        hookRuntime.beginRender();
        current = UseEntityRecords(entity, search);
        hookRuntime.flushEffects();
        while (hookRuntime.consumeRerenderFlag()) {
            hookRuntime.beginRender();
            current = UseEntityRecords(entity, search);
            hookRuntime.flushEffects();
        }
    };

    render();

    return {
        get result() {
            return current;
        },
        rerender(nextEntity = entity, nextSearch = search) {
            entity = nextEntity;
            search = nextSearch;
            render();
        },
        sync() {
            render();
        },
        unmount() {
            hookRuntime.unmount();
        },
    };
}

describe('P1-5 EntityRecordsRequestGuard async race & cross-query loadMore protection', () => {
    beforeEach(() => {
        hookRuntime.reset();
        mockLoadEntityRecords.mockReset();
    });

    it('defines a non-zero search debounce interval', () => {
        expect(DEFAULT_ENTITY_SEARCH_DEBOUNCE_MS).toBeGreaterThan(0);
    });

    it('drops stale out-of-order refresh responses when a newer search epoch starts', () => {
        const guard = new EntityRecordsRequestGuard();
        const epoch1 = guard.NextEpoch();
        const epoch2 = guard.NextEpoch();

        expect(guard.IsCurrent(epoch1)).toBe(false);
        expect(guard.IsCurrent(epoch2)).toBe(true);
    });

    it('invalidates an in-flight loadMore captured from an earlier query when refresh advances the epoch', () => {
        const guard = new EntityRecordsRequestGuard();
        const query1Epoch = guard.NextEpoch();

        // loadMore captures CurrentEpoch while query 1 is active:
        const loadMoreToken = guard.CurrentEpoch;
        expect(guard.IsCurrent(loadMoreToken)).toBe(true);
        expect(loadMoreToken).toBe(query1Epoch);

        // User changes search string -> refresh starts query 2:
        const query2Epoch = guard.NextEpoch();
        expect(guard.IsCurrent(loadMoreToken)).toBe(false);
        expect(guard.IsCurrent(query2Epoch)).toBe(true);
    });

    it('blocks loadMore() while a cross-query refresh() is in flight so stale cursor rows cannot mix into the new query', async () => {
        const q1Page1 = createDeferred<EntityRecordsLoad>();
        const q2Page1 = createDeferred<EntityRecordsLoad>();
        const unexpectedLoadMore = createDeferred<EntityRecordsLoad>();

        mockLoadEntityRecords
            .mockImplementationOnce(() => q1Page1.promise)
            .mockImplementationOnce(() => q2Page1.promise)
            .mockImplementationOnce(() => unexpectedLoadMore.promise);

        const hook = renderRecordsHook('Accounts', '');
        expect(mockLoadEntityRecords).toHaveBeenCalledTimes(1);

        q1Page1.resolve(
            makePage('Accounts', ['acc-1', 'acc-2'], {
                hasMore: true,
                nextStartRow: 50,
                fingerprint: 'fp-accounts',
                totalRowCount: 200,
            })
        );
        await Promise.resolve();
        await Promise.resolve();
        hook.sync();
        expect(hook.result.data?.Rows.map((r) => r.id)).toEqual(['acc-1', 'acc-2']);

        // Switch entity Accounts -> Contacts: refresh() starts for Contacts while dataRef still holds Accounts.
        hook.rerender('Contacts', '');
        expect(mockLoadEntityRecords).toHaveBeenCalledTimes(2);
        expect(hook.result.loading).toBe(true);

        // Trigger loadMore() while Contacts refresh() is still in flight.
        const loadMorePromise = hook.result.loadMore();
        unexpectedLoadMore.resolve(
            makePage('Contacts', ['con-51'], {
                hasMore: false,
                nextStartRow: 100,
                fingerprint: 'fp-accounts',
                totalRowCount: 200,
            })
        );
        await loadMorePromise;
        hook.sync();

        // loadMore() must NOT have issued a 3rd LoadEntityRecords call with Accounts' stale cursor.
        expect(mockLoadEntityRecords).toHaveBeenCalledTimes(2);
        expect(hook.result.data?.Rows.map((r) => r.id)).toEqual(['acc-1', 'acc-2']);

        // When Contacts page 1 resolves, only Contacts rows appear.
        q2Page1.resolve(
            makePage('Contacts', ['con-1'], {
                hasMore: true,
                nextStartRow: 50,
                fingerprint: 'fp-contacts',
                totalRowCount: 75,
            })
        );
        await Promise.resolve();
        await Promise.resolve();
        hook.sync();
        expect(hook.result.data?.Rows.map((r) => r.id)).toEqual(['con-1']);
        hook.unmount();
    });

    it('blocks loadMore() after a failed cross-query refresh() when data still reflects the earlier epoch', async () => {
        const q1Page1 = createDeferred<EntityRecordsLoad>();
        const q2Page1 = createDeferred<EntityRecordsLoad>();

        mockLoadEntityRecords
            .mockImplementationOnce(() => q1Page1.promise)
            .mockImplementationOnce(() => q2Page1.promise);

        const hook = renderRecordsHook('Accounts', '');
        q1Page1.resolve(
            makePage('Accounts', ['acc-1'], {
                hasMore: true,
                nextStartRow: 50,
                fingerprint: 'fp-accounts',
                totalRowCount: 100,
            })
        );
        await Promise.resolve();
        await Promise.resolve();
        hook.sync();

        // Switch to Contacts and fail its page-1 refresh.
        hook.rerender('Contacts', '');
        q2Page1.reject(new Error('network error'));
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        hook.sync();
        expect(hook.result.loading).toBe(false);
        expect(hook.result.error?.message).toBe('network error');

        // data still holds Accounts from epoch 1, so loadMore() for Contacts (epoch 2) must be rejected.
        await hook.result.loadMore();
        expect(mockLoadEntityRecords).toHaveBeenCalledTimes(2);
        hook.unmount();
    });

    it('blocks loadMore() during a same-query pull-to-refresh', async () => {
        const page1 = createDeferred<EntityRecordsLoad>();
        const refreshPage1 = createDeferred<EntityRecordsLoad>();

        mockLoadEntityRecords
            .mockImplementationOnce(() => page1.promise)
            .mockImplementationOnce(() => refreshPage1.promise);

        const hook = renderRecordsHook('Accounts', '');
        page1.resolve(
            makePage('Accounts', ['acc-1'], {
                hasMore: true,
                nextStartRow: 50,
                fingerprint: 'fp-accounts',
                totalRowCount: 100,
            })
        );
        await Promise.resolve();
        await Promise.resolve();
        hook.sync();

        const refreshPromise = hook.result.refresh();
        hook.sync();
        expect(hook.result.loading).toBe(true);

        await hook.result.loadMore();
        expect(mockLoadEntityRecords).toHaveBeenCalledTimes(2);

        refreshPage1.resolve(
            makePage('Accounts', ['acc-1-new'], {
                hasMore: true,
                nextStartRow: 50,
                fingerprint: 'fp-accounts-2',
                totalRowCount: 100,
            })
        );
        await refreshPromise;
        hook.sync();
        expect(hook.result.data?.Rows.map((r) => r.id)).toEqual(['acc-1-new']);
        hook.unmount();
    });

    it('loads more rows after a failed pull-to-refresh of the same query', async () => {
        const page1 = createDeferred<EntityRecordsLoad>();
        const refreshPage1 = createDeferred<EntityRecordsLoad>();

        mockLoadEntityRecords
            .mockImplementationOnce(() => page1.promise)
            .mockImplementationOnce(() => refreshPage1.promise);

        const hook = renderRecordsHook('Accounts', '');
        page1.resolve(
            makePage('Accounts', ['acc-1'], {
                hasMore: true,
                nextStartRow: 50,
                fingerprint: 'fp-accounts',
                totalRowCount: 100,
            })
        );
        await Promise.resolve();
        await Promise.resolve();
        hook.sync();

        const refreshPromise = hook.result.refresh();
        refreshPage1.reject(new Error('network error'));
        await refreshPromise;
        hook.sync();
        expect(hook.result.loading).toBe(false);
        expect(hook.result.data?.Rows.map((r) => r.id)).toEqual(['acc-1']);
        mockLoadEntityRecords.mockImplementationOnce(async () => makePage('Accounts', ['acc-2'], { hasMore: false, nextStartRow: 100, fingerprint: 'fp-accounts', totalRowCount: 100 }));
        await hook.result.loadMore();
        hook.sync();
        expect(hook.result.data?.Rows.map((r) => r.id)).toEqual(['acc-1', 'acc-2']);
        hook.unmount();
    });

    it('disables the Load More button in EntityRecordsScreen while loading is true', () => {
        const screenPath = resolve(
            dirname(fileURLToPath(import.meta.url)),
            '../../app/(tabs)/(home)/explorer/entity/[name].tsx'
        );
        const source = readFileSync(screenPath, 'utf8');
        expect(source).toMatch(/disabled=\{\s*(?:loading\s*\|\|\s*loadingMore|loadingMore\s*\|\|\s*loading)\s*\}/);
    });
});
