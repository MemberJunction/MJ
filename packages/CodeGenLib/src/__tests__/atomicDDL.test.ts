import { describe, expect, it, vi } from 'vitest';
import type { CodeGenConnection } from '../Database/codeGenDatabaseProvider';
import { ApplyDDLAtomically, IsDeadlockError } from '../Database/atomicDDL';

const pgDeadlock = () => Object.assign(new Error('deadlock detected'), { code: '40P01' });
const sqlServerDeadlock = () =>
    Object.assign(new Error('Transaction (Process ID 61) was deadlocked on lock resources with another process.'), { number: 1205 });

/** Each entry is one transaction: an error to throw from its first statement, or null to succeed. */
function makeConn(outcomes: Array<Error | null>, rollbackError?: Error) {
    const log: string[] = [];
    let transactions = 0;
    const conn = {
        beginTransaction: vi.fn(async () => {
            const failure = outcomes[transactions++];
            log.push('begin');
            return {
                query: async (sql: string) => {
                    log.push(sql);
                    if (failure) throw failure;
                    return { recordset: [] };
                },
                commit: async () => { log.push('commit'); },
                rollback: async () => {
                    log.push('rollback');
                    if (rollbackError) throw rollbackError;
                },
            };
        }),
    } as unknown as CodeGenConnection;
    return { conn, log };
}

function makeDelay() {
    return vi.fn(async (_delayMs: number) => undefined);
}

describe('ApplyDDLAtomically', () => {
    it('rolls back and runs the whole transaction again after a PostgreSQL deadlock', async () => {
        const { conn, log } = makeConn([pgDeadlock(), null]);
        const DelayFn = makeDelay();

        const result = await ApplyDDLAtomically(conn, 'DDL', 'postgresql', { Label: 'x', DelayFn });

        expect(result.Applied).toBe(true);
        expect(result.ErrorMessage).toBeUndefined();
        expect(log).toEqual(['begin', 'DDL', 'rollback', 'begin', 'DDL', 'commit']);
        expect(DelayFn).toHaveBeenCalledTimes(1);
    });

    it('repeats every GO batch after a SQL Server deadlock, even when the driver refuses the rollback', async () => {
        const { conn, log } = makeConn([sqlServerDeadlock(), null], new Error('Transaction has been aborted.'));

        const result = await ApplyDDLAtomically(conn, 'A\nGO\nB\nGO\n', 'sqlserver', { Label: 'x', DelayFn: makeDelay() });

        expect(result.Applied).toBe(true);
        expect(log).toEqual(['begin', 'A', 'rollback', 'begin', 'A', 'B', 'commit']);
    });

    it('stops after three retries, waits longer each time, and reports the deadlock', async () => {
        const { conn } = makeConn([pgDeadlock(), pgDeadlock(), pgDeadlock(), pgDeadlock(), null]);
        const DelayFn = makeDelay();

        const result = await ApplyDDLAtomically(conn, 'DDL', 'postgresql', { Label: 'x', DelayFn });

        expect(result).toEqual({ Applied: false, ErrorMessage: 'deadlock detected' });
        expect(conn.beginTransaction).toHaveBeenCalledTimes(4);
        const delays = DelayFn.mock.calls.map(([ms]) => ms);
        expect(delays).toHaveLength(3);
        expect(delays).toEqual([...delays].sort((a, b) => a - b));
    });

    it('does not retry any other error', async () => {
        const { conn, log } = makeConn([Object.assign(new Error('syntax error'), { code: '42601' }), null]);
        const DelayFn = makeDelay();

        const result = await ApplyDDLAtomically(conn, 'DDL', 'postgresql', { Label: 'x', DelayFn });

        expect(result).toEqual({ Applied: false, ErrorMessage: 'syntax error' });
        expect(log).toEqual(['begin', 'DDL', 'rollback']);
        expect(DelayFn).not.toHaveBeenCalled();
    });

    it('runs once when the connection has no transactions to roll back', async () => {
        const query = vi.fn(async () => { throw pgDeadlock(); });

        const result = await ApplyDDLAtomically({ query } as unknown as CodeGenConnection, 'DDL', 'postgresql', { Label: 'x', DelayFn: makeDelay() });

        expect(result).toEqual({ Applied: false, ErrorMessage: 'deadlock detected' });
        expect(query).toHaveBeenCalledTimes(1);
    });
});

describe('IsDeadlockError', () => {
    it('reads the error code of the platform in use', () => {
        expect(IsDeadlockError(pgDeadlock(), 'postgresql')).toBe(true);
        expect(IsDeadlockError(sqlServerDeadlock(), 'sqlserver')).toBe(true);
        expect(IsDeadlockError(Object.assign(new Error('x'), { code: '23505' }), 'postgresql')).toBe(false);
        expect(IsDeadlockError(Object.assign(new Error('x'), { number: 2627 }), 'sqlserver')).toBe(false);
        expect(IsDeadlockError(null, 'postgresql')).toBe(false);
    });
});
