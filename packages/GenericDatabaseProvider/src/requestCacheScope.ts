import { AsyncLocalStorage } from 'node:async_hooks';
import { MJGlobal } from '@memberjunction/global';

const SERVER_REQUEST_CACHE_ALS_KEY = '___MJ_SERVER_REQUEST_CACHE_ALS___';

function getRequestCacheAls(): AsyncLocalStorage<Map<string, unknown>> {
    const store = MJGlobal.Instance.GetGlobalObjectStore() as Record<string, unknown>;
    let als = store[SERVER_REQUEST_CACHE_ALS_KEY] as AsyncLocalStorage<Map<string, unknown>> | undefined;
    if (!als) {
        als = new AsyncLocalStorage<Map<string, unknown>>();
        store[SERVER_REQUEST_CACHE_ALS_KEY] = als;
    }
    return als;
}

/**
 * Runs `fn` inside a per-request `AsyncLocalStorage` cache boundary so server security hooks and
 * providers can memoize per-request lookups (such as anchored conversation visibility per user)
 * without leaking across concurrent requests or pulling heavyweight entity packages into auth guards.
 */
export function RunWithServerRequestCache<T>(fn: () => T): T {
    const als = getRequestCacheAls();
    if (als.getStore()) {
        return fn();
    }
    return als.run(new Map<string, unknown>(), fn);
}

/**
 * Returns (creating lazily via `factory`) a namespaced value inside the active request cache scope,
 * or `null` when called outside {@link RunWithServerRequestCache}.
 */
export function GetServerRequestCache<T>(namespace: string, factory: () => T): T | null {
    const store = getRequestCacheAls().getStore();
    if (!store) {
        return null;
    }
    if (!store.has(namespace)) {
        store.set(namespace, factory());
    }
    return store.get(namespace) as T;
}
