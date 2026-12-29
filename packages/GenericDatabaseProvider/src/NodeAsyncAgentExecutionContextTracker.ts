/**
 * @fileoverview Concurrency-safe Node.js `AsyncLocalStorage` tracker for {@link AgentExecutionContext}.
 *
 * `@memberjunction/core` runs in browser bundles and defaults to a browser-safe stack tracker.
 * On Node.js servers, `@memberjunction/generic-database-provider` statically imports
 * `AsyncLocalStorage` from `node:async_hooks` and installs {@link NodeAsyncAgentExecutionContextTracker}
 * on `AgentExecutionContext.Instance` at module load so concurrent agent runs never leak ambient
 * agent identity across interleaved async execution chains.
 *
 * @module @memberjunction/generic-database-provider
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import type {
    AgentExecutionContextFrame,
    IAgentExecutionContextTracker,
} from '@memberjunction/core';

export class NodeAsyncAgentExecutionContextTracker implements IAgentExecutionContextTracker {
    public readonly IsAsyncSafe = true;
    private readonly _storage = new AsyncLocalStorage<AgentExecutionContextFrame | null>();

    public Run<T>(frame: AgentExecutionContextFrame, fn: () => T): T {
        return this._storage.run(frame, fn);
    }

    public RunWithoutAgent<T>(fn: () => T): T {
        return this._storage.run(null, fn);
    }

    public GetCurrent(): AgentExecutionContextFrame | null {
        return this._storage.getStore() ?? null;
    }
}
