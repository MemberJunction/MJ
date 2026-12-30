import { GetGlobalObjectStore } from '@memberjunction/global';

/** Runs `work` inside a scope where trusted server reads are not held to the external row ceiling. */
export type UnboundedServerReadRunner = <T>(work: () => T) => T;

/** Kept in the global object store, not a module static, so every copy of this package in a process sees one value. */
const UNBOUNDED_SERVER_READ_RUNNER_KEY = '___MJCore___UnboundedServerReadRunner';

/**
 * Registers the runner that opens an unbounded server read scope. The server data provider registers one
 * when it loads; pass `null` to clear it. Without a runner, {@link RunWithUnboundedServerRead} just runs `work`.
 */
export function SetUnboundedServerReadRunner(runner: UnboundedServerReadRunner | null): void {
    const store = GetGlobalObjectStore();
    if (!store) {
        throw new Error('SetUnboundedServerReadRunner: no global object store is available');
    }
    store[UNBOUNDED_SERVER_READ_RUNNER_KEY] = runner;
}

/**
 * Runs `work` so that reads it makes as an end user may return every matching row instead of stopping at
 * the external row ceiling. For trusted server code that must read a full set (duplicate detection, list
 * materialization, data context loading). It grants no extra permission: the read still runs as the
 * same user with the same entity and row checks.
 */
export function RunWithUnboundedServerRead<T>(work: () => T): T {
    const runner = GetGlobalObjectStore()?.[UNBOUNDED_SERVER_READ_RUNNER_KEY];
    return typeof runner === 'function' ? (runner as UnboundedServerReadRunner)(work) : work();
}
