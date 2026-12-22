/**
 * @fileoverview Lets values that are ready at the same time share one write.
 *
 * @module @memberjunction/task-graph
 */

/** A write that has not started yet and still accepts values. */
interface WaitingWrite<TValue, TResult> {
    Values: TValue[];
    /** One result per value, in the same order. */
    Results: Promise<TResult[]>;
}

/**
 * Runs one write at a time per key. Values that arrive while a write runs are stored together by the
 * next write, so many values that arrive at once need only a few writes. There is no timer: a value
 * that arrives when no write runs is stored at once.
 *
 * It works within one process. A write that other processes can also do needs a lock of its own.
 */
export class SharedWriteQueue<TValue, TResult> {
    private readonly waiting = new Map<string, WaitingWrite<TValue, TResult>>();
    /** The newest write of each key, running or waiting. These promises never reject. */
    private readonly newest = new Map<string, Promise<void>>();

    /**
     * Stores `value` and returns its result after the write that holds it has ended.
     *
     * `write` gets all values of the write in order of arrival and returns one result per value. The
     * caller that starts a write supplies the `write` function for everyone who joins it. When it
     * throws, every caller whose value it held gets the error.
     */
    public async Store(key: string, value: TValue, write: (values: TValue[]) => Promise<TResult[]>): Promise<TResult> {
        const shared = this.waiting.get(key) ?? this.startWrite(key, write);
        const position = shared.Values.push(value) - 1;
        return (await shared.Results)[position];
    }

    private startWrite(key: string, write: (values: TValue[]) => Promise<TResult[]>): WaitingWrite<TValue, TResult> {
        const values: TValue[] = [];
        const results = this.runAfter(this.newest.get(key), () => {
            this.waiting.delete(key);
            return write(values);
        });
        const shared: WaitingWrite<TValue, TResult> = { Values: values, Results: results };
        this.waiting.set(key, shared);

        const ended: Promise<void> = results.then(() => undefined, () => undefined).then(() => {
            if (this.newest.get(key) === ended) this.newest.delete(key);
        });
        this.newest.set(key, ended);
        return shared;
    }

    private async runAfter<T>(previous: Promise<void> | undefined, work: () => Promise<T>): Promise<T> {
        await previous;
        return work();
    }
}
