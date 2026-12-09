import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';

const { RetryOnDeadlock } = createRequire(import.meta.url)('../sql-retry.cjs');

/** An error like the one mssql throws when SQL Server picks the statement as a deadlock victim. */
function deadlockError() {
    return Object.assign(new Error('Transaction was deadlocked on lock resources with another process'), { number: 1205 });
}

describe('RetryOnDeadlock', () => {
    it('runs the work again when it is a deadlock victim, and returns the result of the run that completes', async () => {
        let calls = 0;
        const result = await RetryOnDeadlock(async () => {
            calls++;
            if (calls < 3) {
                throw deadlockError();
            }
            return 'done';
        }, { waitMs: 0 });
        expect(result).toBe('done');
        expect(calls).toBe(3);
    });

    it('throws the deadlock error after the last attempt', async () => {
        let calls = 0;
        await expect(RetryOnDeadlock(async () => {
            calls++;
            throw deadlockError();
        }, { attempts: 4, waitMs: 0 })).rejects.toMatchObject({ number: 1205 });
        expect(calls).toBe(4);
    });
});
