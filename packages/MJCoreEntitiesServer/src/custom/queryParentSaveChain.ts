/**
 * @fileoverview Finding 74: which queries' own saves the current call is part of.
 *
 * A query's save writes its dialect and parameter rows (extraction) before it stamps its
 * fingerprints, so a child row written by that save needs no recording of its own. The marker is
 * carried on the save's own async call chain, so only work the save awaits inherits it. A direct
 * child edit from another request, made while the same query is being saved there, does not see it
 * and records first. A process-wide marker keyed by the `QueryID` a client supplies would let it
 * skip.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { UUIDsEqual } from '@memberjunction/global';

const parentSavesInChain = new AsyncLocalStorage<ReadonlyArray<string>>();

/** Runs `fn` as the save of query `queryID`: work it awaits reads {@link IsQueryParentSaveInChain} as true for that query. */
export function RunAsQueryParentSave<T>(queryID: string, fn: () => T): T {
    const chain = parentSavesInChain.getStore() ?? [];
    return parentSavesInChain.run([...chain, queryID], fn);
}

/** True when the current call is part of the save of query `queryID` (see {@link RunAsQueryParentSave}). */
export function IsQueryParentSaveInChain(queryID: string | null | undefined): boolean {
    if (!queryID) return false;
    return (parentSavesInChain.getStore() ?? []).some((id) => UUIDsEqual(id, queryID));
}
