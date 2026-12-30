import { AsyncLocalStorage } from 'node:async_hooks';

const activeExecutingAgentStore = new AsyncLocalStorage<string>();

/**
 * Returns the ID of the AI agent currently executing an action in this async call tree, if any.
 */
export function GetActiveExecutingAgentID(): string | null {
    return activeExecutingAgentStore.getStore() ?? null;
}

/**
 * Runs `fn` with `agentID` bound as the active executing agent in this async context.
 */
export function RunWithActiveExecutingAgent<T>(agentID: string, fn: () => Promise<T>): Promise<T> {
    if (!agentID?.trim()) {
        return fn();
    }
    return activeExecutingAgentStore.run(agentID, fn);
}
