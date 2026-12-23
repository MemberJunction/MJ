import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MarkInternalRLSSessionStampSkip, UserInfo } from '@memberjunction/core';
import { DoomedTransactionError } from '@memberjunction/generic-database-provider';
import { PostgreSQLDataProvider } from '../PostgreSQLDataProvider.js';

vi.mock('pg', () => ({ default: { Pool: vi.fn(() => ({ connect: vi.fn(), query: vi.fn(), end: vi.fn() })) } }));

interface MockClient {
    queries: string[];
    query: ReturnType<typeof vi.fn>;
    release: ReturnType<typeof vi.fn>;
}

function createMockClient(impl?: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[]; fields?: unknown[]; command?: string }>): MockClient {
    const client: MockClient = {
        queries: [],
        query: vi.fn(async (sql: string, params?: unknown[]) => {
            client.queries.push(sql);
            if (impl) {
                return impl(sql, params);
            }
            return { rows: [], fields: [] };
        }),
        release: vi.fn(),
    };
    return client;
}

describe('PostgreSQLDataProvider transaction lifecycle and own-connection execution', () => {
    let provider: PostgreSQLDataProvider;
    let pool: MockClient;

    beforeEach(() => {
        provider = new PostgreSQLDataProvider();
        pool = createMockClient();
        const cm = (provider as unknown as { _connectionManager: { Pool: unknown } })._connectionManager;
        Object.defineProperty(cm, 'Pool', { value: pool, configurable: true });
    });

    describe('ambient transaction member isolation during AbandonPhysicalTransaction', () => {
        it('rejects ambient ExecuteSQL, RunColocatedSQL, and ExecuteSQLBatch with DoomedTransactionError instead of falling back to the pool while ROLLBACK is pending', async () => {
            let resolveAbandonRollback!: () => void;
            let abandonRollbackStarted!: () => void;
            const rollbackStartedPromise = new Promise<void>((resolve) => {
                abandonRollbackStarted = resolve;
            });

            const txClient = createMockClient(async (sql: string) => {
                if (sql === 'COMMIT') {
                    throw new Error('commit failed');
                }
                if (sql === 'ROLLBACK') {
                    abandonRollbackStarted();
                    await new Promise<void>((resolve) => {
                        resolveAbandonRollback = resolve;
                    });
                }
                return { rows: [] };
            });

            const cm = (provider as unknown as { _connectionManager: { AcquireClient: () => Promise<unknown> } })._connectionManager;
            cm.AcquireClient = vi.fn(async () => txClient);

            await provider.BeginTransaction();

            // Trigger CommitTransaction failure -> AbandonPhysicalTransaction suspends awaiting ROLLBACK
            const commitPromise = provider.CommitTransaction();
            await rollbackStartedPromise;

            // Concurrent statements from the same ambient transaction scope must fail loudly with DoomedTransactionError
            await expect(provider.ExecuteSQL('SELECT 1 AS item_a')).rejects.toBeInstanceOf(DoomedTransactionError);
            await expect(provider.RunColocatedSQL('SELECT 2 AS item_b')).rejects.toBeInstanceOf(DoomedTransactionError);
            await expect(provider.ExecuteSQLBatch(['SELECT 3 AS item_c', 'SELECT 4 AS item_d'])).rejects.toBeInstanceOf(DoomedTransactionError);

            // Also verify RunColocatedSQL with RLS session stamping enabled rejects with DoomedTransactionError
            Object.defineProperty(provider, 'EnableRLSSessionStamping', { get: () => true, configurable: true });
            await expect(provider.RunColocatedSQL('SELECT 5 AS item_e')).rejects.toBeInstanceOf(DoomedTransactionError);

            // None of the member queries may have reached the shared pool
            expect(pool.queries).toEqual([]);

            resolveAbandonRollback();
            await expect(commitPromise).rejects.toThrow('commit failed');
        });
    });

    describe('RollbackPhysicalTransaction error handling', () => {
        it('discards the PoolClient with an Error argument when ROLLBACK rejects and clears the handle', async () => {
            const rollbackError = new Error('rollback timeout');
            const txClient = createMockClient(async (sql: string) => {
                if (sql === 'ROLLBACK') {
                    throw rollbackError;
                }
                return { rows: [] };
            });

            const cm = (provider as unknown as { _connectionManager: { AcquireClient: () => Promise<unknown> } })._connectionManager;
            cm.AcquireClient = vi.fn(async () => txClient);

            await provider.BeginTransaction();
            await expect(provider.RollbackTransaction()).rejects.toThrow('rollback timeout');

            expect(txClient.release).toHaveBeenCalledTimes(1);
            expect(txClient.release).toHaveBeenCalledWith(expect.any(Error));
            expect(provider.IsInTransaction).toBe(false);
            expect(provider.ActiveTransactionClient).toBeNull();
        });

        it('clears the transaction handle before calling release() so a release() error does not retain a stale handle', async () => {
            const txClient = createMockClient();
            txClient.release.mockImplementation(() => {
                throw new Error('release failed');
            });

            const cm = (provider as unknown as { _connectionManager: { AcquireClient: () => Promise<unknown> } })._connectionManager;
            cm.AcquireClient = vi.fn(async () => txClient);

            await provider.BeginTransaction();
            await expect(provider.RollbackTransaction()).rejects.toThrow('release failed');

            expect(provider.IsInTransaction).toBe(false);
            expect(provider.ActiveTransactionClient).toBeNull();
        });

        it('rejects a member statement issued while an ordinary ROLLBACK is pending, and accepts one after it', async () => {
            let finish!: () => void;
            const tx = createMockClient(async (sql: string) => {
                if (sql === 'ROLLBACK') await new Promise<void>((r) => { finish = r; });
                return { rows: [] };
            });
            const cm = (provider as unknown as { _connectionManager: { AcquireClient: () => Promise<unknown> } })._connectionManager;
            cm.AcquireClient = vi.fn(async () => tx);
            await provider.BeginTransaction();
            const rollback = provider.RollbackTransaction();
            await vi.waitFor(() => expect(tx.queries).toContain('ROLLBACK'));
            await expect(provider.ExecuteSQL('SELECT 1 AS item_a')).rejects.toBeInstanceOf(DoomedTransactionError);
            finish();
            await rollback;
            await provider.ExecuteSQL('SELECT 2 AS item_b');
            expect(tx.queries.filter((q) => q.startsWith('SELECT'))).toEqual([]);
            expect(pool.queries).toHaveLength(1);
            expect(tx.release).toHaveBeenCalledTimes(1);

            await provider.BeginTransaction();
            await provider.CommitTransaction();
            await provider.ExecuteSQL('SELECT 3 AS item_c');
            expect(pool.queries).toHaveLength(2);
        });
    });

    describe('own-connection timeout preservation and DescribeStatement rollback cleanup', () => {
        it('preserves timeoutMs via BEGIN and SET LOCAL statement_timeout when RLS stamping is enabled with a skip mode', async () => {
            const ownClient = createMockClient();
            const cm = (provider as unknown as { _connectionManager: { AcquireClient: () => Promise<unknown> } })._connectionManager;
            cm.AcquireClient = vi.fn(async () => ownClient);
            Object.defineProperty(provider, 'EnableRLSSessionStamping', { get: () => true, configurable: true });

            const options = MarkInternalRLSSessionStampSkip({ timeoutMs: 750, description: 'timed-skip-query' }, 'clear-only');
            const user = new UserInfo(undefined, { ID: 'user-a', Email: 'user-a@example.com', Name: 'User A' });

            await provider.ExecuteSQL('SELECT 1 AS item_1', [], options, user);

            expect(ownClient.queries).toContain('BEGIN');
            expect(ownClient.queries).toContain('SET LOCAL statement_timeout = 750');
            expect(ownClient.queries).toContain('COMMIT');
        });

        it('discards the pooled client in DescribeStatement when ROLLBACK fails instead of running releaseOwnConnection', async () => {
            const describeClient = createMockClient(async (sql: string) => {
                if (sql === 'ROLLBACK') {
                    throw new Error('rollback failed');
                }
                return { rows: [], fields: [] };
            });

            const cm = (provider as unknown as { _connectionManager: { AcquireClient: () => Promise<unknown> } })._connectionManager;
            cm.AcquireClient = vi.fn(async () => describeClient);

            const result = await provider.DescribeStatement('SELECT 1 AS item_1');

            expect(result.Success).toBe(false);
            expect(describeClient.queries).not.toContain('SELECT pg_advisory_unlock_all()');
            expect(describeClient.release).toHaveBeenCalledTimes(1);
            expect(describeClient.release).toHaveBeenCalledWith(expect.any(Error));
        });
    });
});
