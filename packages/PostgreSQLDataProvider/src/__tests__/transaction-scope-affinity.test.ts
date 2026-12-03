import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PostgreSQLDataProvider } from '../PostgreSQLDataProvider.js';

vi.mock('pg', () => ({ default: { Pool: vi.fn(() => ({ connect: vi.fn(), query: vi.fn(), end: vi.fn() })) } }));

/** #4786 — the transaction client serves only the async scope that began the transaction. */
type Recorder = { queries: string[]; query: (sql: string) => Promise<{ rows: unknown[] }>; release: () => void };

function gate(): { wait: Promise<void>; open: () => void } {
    let open!: () => void;
    const wait = new Promise<void>((resolve) => { open = resolve; });
    return { wait, open };
}

describe('PostgreSQLDataProvider — transaction scope affinity (#4786)', () => {
    let provider: PostgreSQLDataProvider;
    let client: Recorder;
    let pool: Recorder;

    beforeEach(() => {
        provider = new PostgreSQLDataProvider();
        const recorder = (): Recorder => {
            const r: Recorder = {
                queries: [],
                query: vi.fn(async (sql: string) => { r.queries.push(sql); return { rows: [] }; }),
                release: vi.fn(),
            };
            return r;
        };
        client = recorder();
        pool = recorder();
        const cm = (provider as unknown as { _connectionManager: { AcquireClient: () => Promise<unknown>; Pool: unknown } })._connectionManager;
        cm.AcquireClient = vi.fn(async () => client);
        Object.defineProperty(cm, 'Pool', { value: pool, configurable: true });
    });

    it('the member and its descendants use the transaction client; an unrelated caller uses the pool', async () => {
        const aOpen = gate();
        const b = (async () => { await aOpen.wait; await provider.ExecuteSQL('SELECT 2 AS b', []); })();
        await provider.BeginTransaction();
        await provider.ExecuteSQL('SELECT 1 AS a', []);
        await (async () => { await Promise.resolve(); await provider.ExecuteSQL('SELECT 3 AS child', []); })();
        aOpen.open();
        await b;
        await provider.RollbackTransaction();
        expect(client.queries).toEqual(['BEGIN', 'SELECT 1 AS a', 'SELECT 3 AS child', 'ROLLBACK']);
        expect(pool.queries).toEqual(['SELECT 2 AS b']);
    });

    it('RunColocatedSQL follows the same rule', async () => {
        const aOpen = gate();
        const b = (async () => { await aOpen.wait; await provider.RunColocatedSQL('SELECT 5'); })();
        await provider.BeginTransaction();
        await provider.RunColocatedSQL('SELECT 4');
        aOpen.open();
        await b;
        await provider.CommitTransaction();
        expect(client.queries).toContain('SELECT 4');
        expect(pool.queries).toEqual(['SELECT 5']);
    });

    it('savepoint SQL issued from an unrelated scope that settles the nested frame still reaches the transaction client', async () => {
        const settle = gate();
        const settler = (async () => { await settle.wait; await provider.RollbackTransaction(); })(); // predates the begin
        await provider.BeginTransaction();
        await provider.BeginTransaction();
        settle.open();
        await settler;
        await provider.CommitTransaction();
        const savepointSQL = client.queries.filter((q) => /SAVEPOINT/i.test(q));
        expect(savepointSQL.some((q) => /^SAVEPOINT/i.test(q))).toBe(true);
        expect(savepointSQL.some((q) => /^ROLLBACK TO SAVEPOINT/i.test(q))).toBe(true);
        expect(pool.queries.filter((q) => /SAVEPOINT/i.test(q))).toEqual([]);
    });

    describe('caller-supplied SQL protections follow the caller, not the instance', () => {
        /** Every AcquireClient hands out a fresh client, so the transaction's client and an own connection are told apart. */
        let acquired: Recorder[];

        beforeEach(() => {
            acquired = [];
            const cm = (provider as unknown as { _connectionManager: { AcquireClient: () => Promise<unknown> } })._connectionManager;
            cm.AcquireClient = vi.fn(async () => {
                const r: Recorder = {
                    queries: [],
                    query: vi.fn(async (sql: string) => { r.queries.push(sql); return { rows: [] }; }),
                    release: vi.fn(),
                };
                acquired.push(r);
                return r;
            });
        });

        it('an unrelated caller asking for a read-only transaction gets one while someone else\'s transaction is open', async () => {
            const aOpen = gate();
            const b = (async () => {
                await aOpen.wait;
                await provider.ExecuteSQL('SELECT 7 AS caller_sql', [], { readOnlyTransaction: true });
            })();
            await provider.BeginTransaction();
            aOpen.open();
            await b;
            await provider.RollbackTransaction();
            const [txClient, ownClient] = acquired;
            expect(txClient.queries).not.toContain('SELECT 7 AS caller_sql');
            expect(pool.queries).not.toContain('SELECT 7 AS caller_sql');
            expect(ownClient?.queries.slice(0, 3)).toEqual(['BEGIN READ ONLY', 'SELECT 7 AS caller_sql', 'ROLLBACK']);
        });

        it('an unrelated caller\'s statement timeout is applied while someone else\'s transaction is open', async () => {
            const aOpen = gate();
            const b = (async () => {
                await aOpen.wait;
                await provider.ExecuteSQL('SELECT 8 AS timed', [], { timeoutMs: 300 });
            })();
            await provider.BeginTransaction();
            aOpen.open();
            await b;
            await provider.RollbackTransaction();
            const ownClient = acquired[1];
            expect(ownClient?.queries.slice(0, 3)).toEqual(['BEGIN', 'SET LOCAL statement_timeout = 300', 'SELECT 8 AS timed']);
        });

        it('a member\'s read-only request still runs inside its own transaction', async () => {
            await provider.BeginTransaction();
            await provider.ExecuteSQL('SELECT 9 AS member_sql', [], { readOnlyTransaction: true });
            await provider.CommitTransaction();
            expect(acquired).toHaveLength(1);
            expect(acquired[0].queries).toEqual(['BEGIN', 'SELECT 9 AS member_sql', 'COMMIT']);
        });
    });

    it.each(['commit', 'rollback'] as const)('a metadata refresh armed inside an open transaction waits for its %s (#4486)', async (end) => {
        vi.useFakeTimers();
        try {
            const refresh = vi.spyOn(provider, 'Refresh').mockResolvedValue(true);
            const arm = (): void => (provider as unknown as { scheduleMetadataMemberRefresh(): void }).scheduleMetadataMemberRefresh();
            const windowMs = PostgreSQLDataProvider.MetadataDatasetRefreshDebounceMs;
            await provider.BeginTransaction();
            arm(); // as a member-entity save inside the transaction does

            // Several windows pass with the transaction open: under MVCC a read now would see the
            // pre-commit snapshot and never be repeated, so the refresh keeps re-arming instead.
            await vi.advanceTimersByTimeAsync(windowMs * 5);
            expect(refresh).not.toHaveBeenCalled();

            await (end === 'commit' ? provider.CommitTransaction() : provider.RollbackTransaction());
            await vi.advanceTimersByTimeAsync(windowMs + 1);
            expect(refresh).toHaveBeenCalledTimes(1);
        } finally {
            vi.useRealTimers();
        }
    });
    it('a failed outermost BEGIN releases the client and leaves no handle behind, so a later metadata refresh does not wait', async () => {
        vi.useFakeTimers();
        try {
            const refresh = vi.spyOn(provider, 'Refresh').mockResolvedValue(true);
            const arm = (): void => (provider as unknown as { scheduleMetadataMemberRefresh(): void }).scheduleMetadataMemberRefresh();
            vi.mocked(client.query).mockRejectedValueOnce(new Error('connection lost'));

            await expect(provider.BeginTransaction()).rejects.toThrow('connection lost');
            expect(client.release).toHaveBeenCalledTimes(1);
            expect((provider as unknown as { _transaction: unknown })._transaction).toBeNull();
            expect(provider.IsInTransaction).toBe(false);

            arm(); // as a member-entity save does
            await vi.advanceTimersByTimeAsync(PostgreSQLDataProvider.MetadataDatasetRefreshDebounceMs + 1);
            expect(refresh).toHaveBeenCalledTimes(1);
        } finally {
            vi.useRealTimers();
        }
    });
});
