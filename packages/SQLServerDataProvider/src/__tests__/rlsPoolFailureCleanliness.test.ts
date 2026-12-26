import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Metadata, RLS_SESSION_KEYS, UserInfo } from '@memberjunction/core';

const poolTestState = vi.hoisted(() => {
    const state = {
        nextConnId: 1,
        poolFree: [] as Array<{ id: number; closed: boolean; hasError: boolean; inFlight: boolean; sessionContext: Record<string, string | null> }>,
        evictedConns: [] as Array<{ id: number; closed: boolean; hasError: boolean; inFlight: boolean; sessionContext: Record<string, string | null> }>,
        allConns: [] as Array<{ id: number; closed: boolean; hasError: boolean; inFlight: boolean; sessionContext: Record<string, string | null> }>,
        releasedWhileInFlight: [] as number[],
        failNextBatchAfterStamp: false,
        failClearBatch: false,
        timeoutNextQuery: false,
        deferNextQuery: false,
        resolveDeferredQuery: null as (() => void) | null,
    };
    return state;
});

function resetPoolSim(): void {
    poolTestState.nextConnId = 1;
    poolTestState.poolFree = [];
    poolTestState.evictedConns = [];
    poolTestState.allConns = [];
    poolTestState.releasedWhileInFlight = [];
    poolTestState.failNextBatchAfterStamp = false;
    poolTestState.failClearBatch = false;
    poolTestState.timeoutNextQuery = false;
    poolTestState.deferNextQuery = false;
    poolTestState.resolveDeferredQuery = null;
}

vi.mock('mssql', async () => {
    const actual = await vi.importActual<{ default: Record<string, unknown> }>('mssql');
    const types = actual.default.TYPES as Record<string, unknown>;

    function createFreshConn() {
        const conn = {
            id: poolTestState.nextConnId++,
            closed: false,
            hasError: false,
            inFlight: false,
            sessionContext: {} as Record<string, string | null>,
        };
        poolTestState.allConns.push(conn);
        return conn;
    }

    class SimPool {
        public connected = true;
        public config = {};

        public acquire(_requester: object, cb: (err: unknown, conn: ReturnType<typeof createFreshConn>) => void): void {
            const reused = poolTestState.poolFree.shift();
            const conn = reused && !reused.hasError && !reused.closed ? reused : createFreshConn();
            cb(null, conn);
        }

        public release(conn: ReturnType<typeof createFreshConn>): void {
            if (conn.hasError || conn.closed) {
                poolTestState.evictedConns.push(conn);
                return;
            }
            if (conn.inFlight) {
                poolTestState.releasedWhileInFlight.push(conn.id);
            }
            poolTestState.poolFree.push(conn);
        }
    }

    class SimTransaction {
        public parent: unknown;
        constructor(parent: unknown) {
            this.parent = parent;
        }
        async begin(): Promise<void> {}
        async commit(): Promise<void> {}
        async rollback(): Promise<void> {}
    }

    class SimRequest {
        private parent: SimPool;
        private inputs = new Map<string, unknown>();

        constructor(parent: unknown) {
            this.parent = parent as SimPool;
        }

        public input(name: string, typeOrVal: unknown, val?: unknown): this {
            this.inputs.set(name, arguments.length >= 3 ? val : typeOrVal);
            return this;
        }

        public cancel(): void {}

        public async query(sqlText: string): Promise<{
            recordset: Array<Record<string, unknown>>;
            recordsets: Array<Array<Record<string, unknown>>>;
            rowsAffected: number[];
            output: Record<string, unknown>;
        }> {
            return await new Promise((resolve, reject) => {
                this.parent.acquire(this, (err, conn) => {
                    const release = () => this.parent.release(conn);
                    if (err) {
                        release();
                        reject(err);
                        return;
                    }
                    try {
                        if (poolTestState.timeoutNextQuery) {
                            poolTestState.timeoutNextQuery = false;
                            conn.sessionContext['mj.user_id'] = (this.inputs.get('__mj_rls_user_id') as string | null) ?? null;
                            release();
                            return;
                        }

                        if (poolTestState.deferNextQuery) {
                            poolTestState.deferNextQuery = false;
                            conn.inFlight = true;
                            const stampRegex = /@key\s*=\s*N'([^']+)',\s*@value\s*=\s*@([A-Za-z0-9_]+)/g;
                            let m: RegExpExecArray | null;
                            while ((m = stampRegex.exec(sqlText)) !== null) {
                                conn.sessionContext[m[1]] = (this.inputs.get(m[2]) as string | null) ?? null;
                            }
                            poolTestState.resolveDeferredQuery = () => {
                                conn.inFlight = false;
                                const snap = { ...conn.sessionContext };
                                release();
                                resolve({
                                    recordset: [{ ...snap }],
                                    recordsets: [[{ ...snap }]],
                                    rowsAffected: [1],
                                    output: {},
                                });
                            };
                            return;
                        }

                        const stampRegex = /@key\s*=\s*N'([^']+)',\s*@value\s*=\s*@([A-Za-z0-9_]+)/g;
                        let match: RegExpExecArray | null;
                        const isClearOnlyBatch =
                            sqlText.includes('__mj_rls_user_id') &&
                            this.inputs.get('__mj_rls_user_id') === null &&
                            !sqlText.includes('SELECT ') &&
                            !sqlText.includes('THROW');
                        if (isClearOnlyBatch && poolTestState.failClearBatch) {
                            poolTestState.failClearBatch = false;
                            throw new Error('Socket broken during cleanup');
                        }
                        while ((match = stampRegex.exec(sqlText)) !== null) {
                            const key = match[1];
                            const param = match[2];
                            conn.sessionContext[key] = (this.inputs.get(param) as string | null) ?? null;
                        }

                        if (poolTestState.failNextBatchAfterStamp) {
                            poolTestState.failNextBatchAfterStamp = false;
                            throw new Error('Simulated mid-batch constraint failure after SESSION_CONTEXT stamp');
                        }

                        const snapshot = { ...conn.sessionContext };
                        resolve({
                            recordset: [{ ...snapshot }],
                            recordsets: [[{ ...snapshot }]],
                            rowsAffected: [1],
                            output: {},
                        });
                    } catch (qErr) {
                        reject(qErr);
                    } finally {
                        release();
                    }
                });
            });
        }
    }

    const mod = {
        ...types,
        TYPES: types,
        MAX: actual.default.MAX,
        ConnectionPool: SimPool,
        Transaction: SimTransaction,
        Request: SimRequest,
    };
    return { ...mod, default: mod };
});

import sql from 'mssql';
import { SQLServerDataProvider } from '../SQLServerDataProvider.js';

function makeUser(id: string, email: string): UserInfo {
    return new UserInfo(null, {
        ID: id,
        Name: email,
        Email: email,
        UserRoles: [{ RoleID: '11111111-1111-4111-8111-111111111111', Role: 'UI' }],
    });
}

describe('SQL Server pooled connection cleanliness after failed stamped batch (#7528 §6)', () => {
    beforeEach(() => {
        resetPoolSim();
    });

    it('wipes all 11 mj.* SESSION_CONTEXT keys on the pinned connection when a stamped batch fails so the next borrower sees NULL', async () => {
        const provider = new SQLServerDataProvider();
        const pool = new sql.ConnectionPool({ server: 'localhost', database: 'mj' });
        (provider as unknown as { _pool: unknown })._pool = pool;
        provider.ConfigureRLSEnforcementRollout({ Mode: 'sensitive' });

        const alice = makeUser('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'alice@example.com');

        poolTestState.failNextBatchAfterStamp = true;
        await expect(
            provider.ExecuteSQL("SELECT 1; THROW 50000, 'boom', 1;", undefined, { description: 'failing-alice-batch' }, alice)
        ).rejects.toThrow(/Simulated mid-batch constraint failure/);

        expect(poolTestState.allConns).toHaveLength(1);
        expect(poolTestState.poolFree).toHaveLength(1);
        const conn1 = poolTestState.poolFree[0];
        for (const key of Object.values(RLS_SESSION_KEYS)) {
            expect(conn1.sessionContext[key]).toBeNull();
        }

        const rawSnapshot = await new Promise<Record<string, string | null>>((resolve, reject) => {
            (pool as unknown as { acquire: (r: object, cb: (e: unknown, c: typeof conn1) => void) => void; release: (c: typeof conn1) => void }).acquire({}, (err, c) => {
                if (err) return reject(err);
                const snap = { ...c.sessionContext };
                (pool as unknown as { release: (c: typeof conn1) => void }).release(c);
                resolve(snap);
            });
        });
        expect(rawSnapshot[RLS_SESSION_KEYS.UserID]).toBeNull();
        expect(rawSnapshot[RLS_SESSION_KEYS.UserEmail]).toBeNull();
    });

    it('evicts the pooled connection (hasError = true) if cleanup fails or the query timed out mid-flight', async () => {
        const provider = new SQLServerDataProvider();
        const pool = new sql.ConnectionPool({ server: 'localhost', database: 'mj' });
        (provider as unknown as { _pool: unknown })._pool = pool;
        provider.ConfigureRLSEnforcementRollout({ Mode: 'sensitive' });

        const alice = makeUser('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'alice@example.com');

        poolTestState.failNextBatchAfterStamp = true;
        poolTestState.failClearBatch = true;
        await expect(
            provider.ExecuteSQL('SELECT 1;', undefined, { description: 'failing-clear' }, alice)
        ).rejects.toThrow(/Simulated mid-batch/);
        expect(poolTestState.evictedConns).toHaveLength(1);
        expect(poolTestState.poolFree).toHaveLength(0);

        poolTestState.timeoutNextQuery = true;
        await expect(
            provider.ExecuteSQL('SELECT 1;', undefined, { description: 'timeout-query', timeoutMs: 25 }, alice)
        ).rejects.toThrow(/Query timeout exceeded/);
        expect(poolTestState.evictedConns).toHaveLength(2);
        expect(poolTestState.poolFree).toHaveLength(0);
    });

    it('ExecuteSQLBatchStatic inherits RLS session stamping from Metadata.Provider when active', async () => {
        const provider = new SQLServerDataProvider();
        const pool = new sql.ConnectionPool({ server: 'localhost', database: 'mj' });
        (provider as unknown as { _pool: unknown })._pool = pool;
        provider.ConfigureRLSEnforcementRollout({ Mode: 'sensitive' });

        const prevProvider = Metadata.Provider; // global-provider-ok: testing static ExecuteSQLBatchStatic inheritance from Metadata.Provider
        Metadata.Provider = provider; // global-provider-ok: testing static ExecuteSQLBatchStatic inheritance from Metadata.Provider
        try {
            const bob = makeUser('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'bob@example.com');
            const results = await SQLServerDataProvider.ExecuteSQLBatchStatic(
                pool,
                ['SELECT 1'],
                undefined,
                bob
            );
            expect(results[0][0][RLS_SESSION_KEYS.UserID]).toBe('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
        } finally {
            Metadata.Provider = prevProvider; // global-provider-ok: restoring previous Metadata.Provider after test
        }
    });

    it('evicts a pinned non-transactional connection on timeout even when the query was NOT stamped (wasStamped = false)', async () => {
        const provider = new SQLServerDataProvider();
        const pool = new sql.ConnectionPool({ server: 'localhost', database: 'mj' });
        (provider as unknown as { _pool: unknown })._pool = pool;
        // Native RLS stamping disabled, but user-audit entities exist -> ShouldStampUserAuditOnWrites is true
        // so non-transactional reads still pin heldPoolConn with wasStamped = false.
        provider.ConfigureRLSEnforcementRollout({ Mode: 'off' });
        Object.defineProperty(provider, 'HasAnyUserAuditEntities', { get: () => true, configurable: true });

        poolTestState.timeoutNextQuery = true;
        await expect(
            provider.ExecuteSQL('SELECT 1;', undefined, { description: 'unstamped-pinned-timeout', timeoutMs: 25 })
        ).rejects.toThrow(/Query timeout exceeded/);

        expect(poolTestState.evictedConns).toHaveLength(1);
        expect(poolTestState.evictedConns[0].hasError).toBe(true);
        expect(poolTestState.poolFree).toHaveLength(0);
    });

    it('never releases a pinned connection to the pool while the TDS query is still in-flight when SQL logging rejects', async () => {
        const provider = new SQLServerDataProvider();
        const pool = new sql.ConnectionPool({ server: 'localhost', database: 'mj' });
        (provider as unknown as { _pool: unknown })._pool = pool;
        // User-audit write mode pins non-transactional reads with wasStamped = false.
        provider.ConfigureRLSEnforcementRollout({ Mode: 'off' });
        Object.defineProperty(provider, 'HasAnyUserAuditEntities', { get: () => true, configurable: true });
        (provider as unknown as { _logSqlStatement: () => Promise<void> })._logSqlStatement = async () => {
            throw new Error('SqlLogger disk write failed');
        };

        poolTestState.deferNextQuery = true;
        const execPromise = provider.ExecuteSQL('SELECT 1;', undefined, { description: 'log-reject-while-inflight' });

        // Let the SQL logger reject while the TDS query is still in-flight.
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(poolTestState.releasedWhileInFlight).toEqual([]);
        expect(poolTestState.poolFree.some((c) => c.inFlight)).toBe(false);

        // Complete the deferred TDS query and confirm the logging error still surfaces cleanly.
        poolTestState.resolveDeferredQuery?.();
        await expect(execPromise).rejects.toThrow(/SqlLogger disk write failed/);
        expect(poolTestState.releasedWhileInFlight).toEqual([]);
    });

    it('wipes SESSION_CONTEXT cleanly after settling an in-flight stamped query when SQL logging rejects', async () => {
        const provider = new SQLServerDataProvider();
        const pool = new sql.ConnectionPool({ server: 'localhost', database: 'mj' });
        (provider as unknown as { _pool: unknown })._pool = pool;
        provider.ConfigureRLSEnforcementRollout({ Mode: 'sensitive' });
        (provider as unknown as { _logSqlStatement: () => Promise<void> })._logSqlStatement = async () => {
            throw new Error('SqlLogger disk write failed');
        };

        const alice = makeUser('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'alice@example.com');
        poolTestState.deferNextQuery = true;
        const execPromise = provider.ExecuteSQL('SELECT 1;', undefined, { description: 'stamped-log-reject' }, alice);

        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(poolTestState.releasedWhileInFlight).toEqual([]);

        poolTestState.resolveDeferredQuery?.();
        await expect(execPromise).rejects.toThrow(/SqlLogger disk write failed/);
        expect(poolTestState.releasedWhileInFlight).toEqual([]);
        expect(poolTestState.poolFree).toHaveLength(1);
        expect(poolTestState.poolFree[0].sessionContext[RLS_SESSION_KEYS.UserID]).toBeNull();
    });
});
