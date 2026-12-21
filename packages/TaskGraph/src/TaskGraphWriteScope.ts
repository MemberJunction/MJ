/**
 * @fileoverview The in-process scope the task-graph service and dispatcher save their own
 * `MJ: Tasks` rows in. `MJTaskEntityServer` (`@memberjunction/core-entities-server`) accepts a
 * change to a workflow's or a step's task-graph fields only inside it.
 *
 * Held in the global object store under {@link TASK_GRAPH_WRITE_SCOPE_STORE_KEY}, so this package
 * and the entity subclass share one instance without depending on each other.
 *
 * @module @memberjunction/task-graph
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { MJGlobal } from '@memberjunction/global';
import { TASK_GRAPH_WRITE_SCOPE_STORE_KEY } from '@memberjunction/ai-core-plus';

/** The process-wide scope, created on first use. */
function taskWriteScope(): AsyncLocalStorage<true> {
    const store = MJGlobal.Instance.GetGlobalObjectStore();
    let scope = store[TASK_GRAPH_WRITE_SCOPE_STORE_KEY] as AsyncLocalStorage<true> | undefined;
    if (!scope) {
        scope = new AsyncLocalStorage<true>();
        store[TASK_GRAPH_WRITE_SCOPE_STORE_KEY] = scope;
    }
    return scope;
}

/**
 * Saves a `MJ: Tasks` row as the task graph. Only the save runs inside the scope: wrap exactly the
 * `Save()` of a row this package wrote, nothing wider.
 */
export function SaveAsTaskGraph(row: { Save(): Promise<boolean> }): Promise<boolean> {
    return taskWriteScope().run(true, () => row.Save());
}
