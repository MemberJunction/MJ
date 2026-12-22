/**
 * @fileoverview Concurrency-safe Node.js `AsyncLocalStorage` tracker for
 * {@link AIExperimentContextManager}.
 *
 * Mirrors `NodeAsyncServerOperationScopeTracker` from `@memberjunction/generic-database-provider`:
 * `@memberjunction/ai-core-plus` stays browser-safe with a stack fallback, while MJServer installs
 * this `AsyncLocalStorage`-backed tracker at module load so interleaved concurrent requests never
 * leak live canary experiment context across async boundaries.
 *
 * @module @memberjunction/server
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import {
    AIExperimentContextManager,
    type AIExperimentContext,
    type IAIExperimentContextTracker,
} from '@memberjunction/ai-core-plus';

export class NodeAsyncAIExperimentContextTracker implements IAIExperimentContextTracker {
    public readonly IsAsyncSafe = true;
    private readonly storage = new AsyncLocalStorage<AIExperimentContext>();

    public RunInContext<T>(context: AIExperimentContext, fn: () => T): T {
        return this.storage.run(context, fn);
    }

    public GetContext(): AIExperimentContext | undefined {
        return this.storage.getStore();
    }
}

/**
 * Installs {@link NodeAsyncAIExperimentContextTracker} onto
 * {@link AIExperimentContextManager.Instance} (idempotent when already async-safe).
 */
export function InstallNodeAsyncAIExperimentContextTracker(): NodeAsyncAIExperimentContextTracker {
    const existing = AIExperimentContextManager.Instance.GetTracker();
    if (existing instanceof NodeAsyncAIExperimentContextTracker) {
        return existing;
    }
    const tracker = new NodeAsyncAIExperimentContextTracker();
    AIExperimentContextManager.Instance.SetTracker(tracker);
    return tracker;
}
