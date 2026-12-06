import { LogWarning } from './logging';

/**
 * One caller waiting on a coalesced batch: the promise it is awaiting, settled with only its own
 * result or its own error.
 */
export interface CoalescedCaller<TResult> {
    resolve: (result: TResult) => void;
    reject: (error: unknown) => void;
}

/**
 * Settles a batch that merged requests from callers who do not know about each other — the RunViews
 * coalescer, the record-name coalescer and the dataset-status coalescer.
 *
 * Merging is a transport optimization, so it must never change what a caller sees. If the merged run
 * throws, nothing says which caller caused it, so each caller is run once on its own and settled with
 * its own result or error. One caller's bad request (an unknown entity, a denied view) therefore never
 * fails another caller that only shared its coalesce window (MJ#6278). Each caller is re-run at most
 * once, never in a loop: a merged failure costs one extra request per caller, and only when it fails.
 *
 * A lone caller is run alone straight away, since its batch was already its own.
 *
 * @param callers - The callers drained from the coalesce queue.
 * @param runMerged - Runs every caller's request as one batch and returns one result per caller, in
 *   the same order. A throw, or a result count that does not match, means the batch failed as a whole.
 * @param runAlone - Runs one caller's request as its own batch.
 * @param batchName - Names the coalescer in the log line written when a merged run fails.
 */
export async function SettleCoalescedBatch<TCaller extends CoalescedCaller<TResult>, TResult>(
    callers: readonly TCaller[],
    runMerged: (callers: readonly TCaller[]) => Promise<TResult[]>,
    runAlone: (caller: TCaller) => Promise<TResult>,
    batchName: string
): Promise<void> {
    if (callers.length === 0) {
        return;
    }
    if (callers.length > 1) {
        try {
            const results = await runMerged(callers);
            if (results.length !== callers.length) {
                throw new Error(`merged run returned ${results.length} results for ${callers.length} callers`);
            }
            callers.forEach((caller, i) => caller.resolve(results[i]));
            return;
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            LogWarning(`${batchName}: merged batch of ${callers.length} callers failed (${message}); running each caller on its own`);
        }
    }
    await Promise.all(callers.map(caller => settleAlone(caller, runAlone)));
}

/** Runs one caller's request on its own and settles that caller with the outcome. */
async function settleAlone<TCaller extends CoalescedCaller<TResult>, TResult>(
    caller: TCaller,
    runAlone: (caller: TCaller) => Promise<TResult>
): Promise<void> {
    try {
        caller.resolve(await runAlone(caller));
    } catch (err) {
        caller.reject(err);
    }
}
