/**
 * @fileoverview Concurrency-safe Node.js `AsyncLocalStorage` tracker for {@link RLSSessionContext}.
 *
 * `@memberjunction/core` runs in browser bundles and defaults to a synchronous stack tracker.
 * On Node.js servers, `@memberjunction/generic-database-provider` statically imports
 * `AsyncLocalStorage` from `node:async_hooks` and installs {@link NodeAsyncRLSIdentityTracker}
 * on `RLSSessionContext.Instance` at module load so concurrent interleaved requests never leak
 * ambient RLS session identities across async execution chains.
 *
 * @module @memberjunction/generic-database-provider
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import type { IRLSRequestIdentityTracker, UserInfo } from '@memberjunction/core';

export class NodeAsyncRLSIdentityTracker implements IRLSRequestIdentityTracker {
    public readonly IsAsyncSafe = true;
    private readonly _storage = new AsyncLocalStorage<UserInfo | null>();

    public RunWithUser<T>(user: UserInfo | null, fn: () => T): T {
        return this._storage.run(user ?? null, fn);
    }

    public RunWithoutUser<T>(fn: () => T): T {
        return this._storage.run(null, fn);
    }

    public GetAmbientUser(): UserInfo | null {
        return this._storage.getStore() ?? null;
    }
}
